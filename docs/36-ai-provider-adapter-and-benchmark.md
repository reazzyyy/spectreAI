# 36. AI-адаптер Рег.облака и benchmark-харнесс (ТЗ для Cursor)

**Статус:** PROPOSED implementation spec. Не меняет D-015/D-035/D-044, не закрывает O-002, Gate B, FILE-009, O-006.
**Дата:** 2026-12-02
**Назначение:** добавить в `packages/ai-gateway` реальный HTTP-адаптер для Рег.облака и отдельный benchmark-скрипт, который измеряет модели из шортлиста **D-044** на **только синтетических данных в тестовой среде**.

> Это шаг «Benchmark + адаптеры» из плана (Дорожка A). Он деблокирует O-001, не трогая O-002: клиентские документы в этом срезе никуда не отправляются.

## 0. Сначала прочитай

1. `AGENTS.md`, `docs/decisions-log.md` (особенно **D-044**, **D-035**, **D-015**, **O-002**), `docs/DOCUMENTATION-GOVERNANCE.md`.
2. Скилы: `spec-driven-development` → `incremental-implementation` → `test-driven-development` → `code-review-and-quality` → `git-workflow-and-versioning`.
3. `packages/ai-gateway/README.md`, `packages/ai-gateway/src/index.ts`, `packages/ai-gateway/src/transfer-policy.ts`, `packages/ai-gateway/src/index.test.ts`.

## 1. Цель и границы

**Делаем:**
- `RegCloudProvider` — адаптер, реализующий `TextGenerator` и вызывающий OpenAI-совместимый API Рег.облака (`POST /chat/completions`, `GET /models`).
- benchmark-скрипт (standalone, `tsx`), который: листит модели, прогоняет фиксированный набор **синтетических** промптов, замеряет задержку/токены/приблизительную стоимость, печатает отчёт.

**НЕ делаем / жёсткие запреты:**
- ❌ не отправляем клиентские документы/тексты (O-002 открыт);
- ❌ не подключаем адаптер в продакшн-путь (chat/generate/поиск) — production `AiGateway` остаётся `SyntheticAIProvider`-only;
- ❌ не ослабляем `assertTransferAllowed` — внешний вызов в production по-прежнему блокируется до O-002;
- ❌ не логируем API-ключ, промпты или ответы целиком (только токены/латенси);
- ❌ не добавляем embedding/rerank (Gate B открыт; у Рег.облака их нет) и не подключаем другие провайдеры.

## 2. Архитектура

```text
benchmark script (tsx, dev/test only)
   └─ RegCloudProvider.generateText(...)  — напрямую, минуя production AiGateway
        └─ POST https://ai.reg.cloud/v1/chat/completions  (OpenAI-совместимо)
```

Ключевой принцип: **харнесс не идёт через production `AiGateway.generateText`**, чтобы ни при каком изменении не расслабить transfer-gate. `assertTransferAllowed` и `requestedExecutionMode` не трогаем.

## 3. Типы (минимальное обобщение, без изменения поведения)

Сейчас `GenerateTextResult` жёстко типизирован под synthetic (`providerId: "synthetic"`, `modelId: "synthetic-echo"`, `synthetic: true`). Обобщить:

- `providerId: string`, `modelId: string`, `synthetic: boolean`.
- `SyntheticAIProvider` продолжает возвращать `providerId: "synthetic"`, `modelId: "synthetic-echo"`, `synthetic: true` (поведение не меняется).
- `AiGateway` оставить synthetic-only: его `generateText` и transfer-gate не меняются.

Это точечная правка типа + регресс-тест, не рефакторинг гейта.

## 4. Файлы

- `packages/ai-gateway/src/regcloud-provider.ts` — `RegCloudProvider` (`TextGenerator`).
- `packages/ai-gateway/src/regcloud-provider.test.ts` — unit-тест с `vi.spyOn(globalThis, "fetch")`.
- `packages/ai-gateway/scripts/benchmark.ts` — харнесс.
- `packages/ai-gateway/scripts/fixtures.ts` — **только синтетические** промпты (hardcoded, без PII и клиентского текста).
- `packages/ai-gateway/package.json` — скрипт `"benchmark": "tsx scripts/benchmark.ts"` (+ `tsx` уже есть в dev-зависимостях api; при необходимости добавить в `@spectre/ai-gateway`).
- `.env.example` — заглушки (см. §6).
- `packages/ai-gateway/README.md` — как запускать и что НЕ делать.

## 5. `RegCloudProvider`

```ts
// псевдокод
class RegCloudProvider implements TextGenerator {
  readonly providerId = "regcloud";
  constructor(readonly cfg: { baseUrl: string; apiKey: string; modelId: string; timeoutMs?: number }) {}
  async generateText(req: GenerateTextRequest): Promise<GenerateTextResult> {
    // POST {baseUrl}/chat/completions
    // body: { model, messages: req.messages, stream: false }
    // headers: Authorization: Bearer <apiKey>, Content-Type: application/json
    // маппинг: choices[0].message.content -> text; usage.prompt_tokens -> inputTokens; completion_tokens -> outputTokens
    // ошибки -> AiGatewayError с кодом (без тела ответа провайдера в сообщении)
  }
}
```

Требования:
- `apiKey` и `baseUrl` берутся **только из параметров конструктора** (не из `process.env` напрямую — так проще тестировать и не светить).
- Таймаут и обработка ошибок; тело ошибки провайдера не логируется и не попадает в текст исключения.
- Не логировать заголовки/ключ.

## 6. Benchmark-скрипт

```bash
pnpm --filter @spectre/ai-gateway benchmark
```

- Читает `REGCLOUD_API_KEY` и `REGCLOUD_BASE_URL` (по умолчанию `https://ai.reg.cloud/v1`); если ключа нет — печатает подсказку и выходит с кодом 2.
- `GET /models` → печатает доступные model id.
- Для каждого `modelId` из списка в скрипте (см. §7) прогоняет fixtures, замеряет: время до ответа, суммарную задержку, input/output токены, приблизительную стоимость по таблице цен (ре-верифицировать перед использованием).
- Печатает таблицу результатов; **не печатает полные промпты/ответы**, только обрезки (например, первые 80 символов) или ничего.
- Жёсткая проверка в начале: fixtures помечены `synthetic_fixture`; никакого пути для пользовательского ввода извне.

`.env` (локально): `REGCLOUD_API_KEY=...`, `REGCLOUD_BASE_URL=https://ai.reg.cloud/v1`.
`.env.example`: только заглушки `# REGCLOUD_API_KEY=` / `# REGCLOUD_BASE_URL=...`.

## 7. Шортлист моделей и цены (для отчёта о стоимости)

Подтверждено официальной инструкцией Рег.облака: base URL `https://ai.reg.cloud/v1`, OpenAI-совместимо; модель `deepseek-v4.1-flash`; параметры `max_tokens`, `temperature`, `top_p`, `presence_penalty` передаются как есть.

Модели из D-044 (точные id из инструкции Рег.облака):
- DeepSeek V4.1 Flash → `deepseek-v4.1-flash`;
- GLM 5.3 Flash → `glm-5.3`;
- Qwen 3.8 27B → `qwen-3.8-27b`;
- Qwen 3.8 Flash Next → `qwen-3.8-flash-next`.

Таблица цен (₽/1M токенов, на 2026-11-26, **ре-верифицировать**): DeepSeek V4.1 Flash 60/105; Qwen 3.8 27B 20/210; Qwen 3.8 Flash Next 30/90; GLM 5.3 Flash 21.6/72. Цены вынести в константу с комментарием «verify against current catalog».

## 8. Тесты

- `regcloud-provider.test.ts` (unit, `fetch` замокан):
  - корректный `POST /chat/completions`, заголовки, маппинг полей;
  - ошибка провайдера → `AiGatewayError` без тела ответа в message;
  - `apiKey` не попадает в логи/сообщения ошибок (spy на console).
- Регресс: `index.test.ts` — `AiGateway` с external-mode всё ещё блокирует (`AI_TRANSFER_BLOCKED`), synthetic-путь не сломан.
- Харнесс сам не покрывается автотестом с реальной сетью; запускается вручную в тестовой среде.

## 9. Приёмка (DoD)

- [ ] `pnpm -r build`, `pnpm --filter @spectre/web lint:all`, `pnpm --filter @spectre/db validate`, `pnpm test` зелёные.
- [ ] `pnpm --filter @spectre/ai-gateway benchmark` запускается в тестовой среде и печатает отчёт по реальным моделям (вручную, по запросу владельца).
- [ ] Production `AiGateway` не изменил поведение: только synthetic, external блокируется.
- [ ] Ключ нигде не закоммичен и не логируется; `.env.example` содержит только заглушки.
- [ ] O-002 не закрыт; README явно пишет «synthetic/test only».

## 10. Срезы (PR)

1. **`feat`:** обобщение `GenerateTextResult` + `RegCloudProvider` + unit-тесты (без сети).
2. **`chore`:** `scripts/benchmark.ts` + `scripts/fixtures.ts` + npm-скрипт + `.env.example` заглушки + README.
3. (по запросу владельца) запуск харнесса на реальном API и фиксация результатов в отдельном отчёте, не в коде.

## 11. Шаблон отчёта по каждому PR

1. Что реализовано и каким тестом покрыто.
2. Изменённые файлы.
3. Реально запущенные команды и результат.
4. Подтверждение: ключ не в коммите; клиентские данные не используются; production-гейт не ослаблен.
5. Оставшийся долг (OpenAI/Selectel адаптеры позже, embedding после Gate B).
