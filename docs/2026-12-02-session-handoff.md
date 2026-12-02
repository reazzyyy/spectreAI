# Handoff: текущее состояние и следующие шаги (2026-12-02)

**Зачем:** перенести контекст в новую сессию без потерь. Источники истины — `docs/decisions-log.md`, `AGENTS.md`, `docs/26-codebase-current-state.md`, `tasks/roadmap.md`. Этот файл — быстрый снимок, не канон.

## 1. Что в `main` (проверено прогоном)

- Фазы 0–6A: scaffold → вход/сессии/org/invites → Workspace/роли/ACL → документы+extract → чат (synthetic) → **FTS-поиск по своим документам** (`docs/35`).
- Quality-план S0–S17 закрыт; решения **D-035…D-042** записаны.
- CI: `test` + `web-e2e` + `typecheck` + `db-validate` + `lint`; на 30.11 — **299 тестов зелёных** на чистой БД; build (Next 16.4.6) и lint:all зелёные.
- RLS: `users`/`sessions` под RLS, вход через `spectre_auth` + `SECURITY DEFINER`; runtime ≠ migrator.

## 2. Модели и провайдеры (D-043 / D-044, 2026-12-01)

- **Инфра и AI — раздельно.** Кандидаты инфраструктуры: Selectel / Рег.облако (РФ, D-014); финализация по договору + 152-ФЗ + резервированию + карте копий + restore-тесту.
- **AI — мультипровайдер:** адаптеры Selectel / Рег.облако / OpenAI (контроль). Шортлист: DeepSeek V4.1 Flash, GLM 5.3 Flash, Qwen 3.8 27B, Qwen 3.8 Flash Next. Финализация по Legal AI Benchmark + юр.гарантиям.
- **Рег.облако:** base `https://ai.reg.cloud/v1`, OpenAI-совместимо. Model id: `deepseek-v4.1-flash`, `glm-5.3`, `qwen-3.8-27b`, `qwen-3.8-flash-next`. Ключ — в корневом `.env` (`REGCLOUD_API_KEY`), никогда в коммит.
- Цены ₽/1M токенов (ре-верифицировать): DeepSeek 60/105 · Qwen 27B 20/210 · Qwen Flash Next 30/90 · GLM 21.6/72.

## 3. Открытые вопросы (не закрыты)

- **O-002** — передача реальных данных внешнему ИИ: **главный блокер**. До закрытия — только in-process Synthetic (D-012/D-035).
- O-001 (модель — финализируется по benchmark), O-003 (хостер), O-004 (OCR), O-005 (хранение), O-006 (правовые источники → Research), O-007 (нагрузка), O-008 MFA/SSO (пост-MVP), O-009 экспорт (пост-MVP), O-010 уведомления.
- **Gate B** (embedding-модель → блокирует vector/6B), **FILE-009** (chunking), **DEC-05** (regenerate/edit).

## 4. Текущая работа (ветка `feature/regcloud-provider`, НЕ закоммичено)

- Cursor реализует `docs/36-ai-provider-adapter-and-benchmark.md` (RegCloud адаптер + benchmark-харнесс, **только синтетика**). В дереве: `M packages/ai-gateway/src/index.ts`, `M .../index.test.ts`, `?? .../regcloud-provider.test.ts`.
- Мои правки **D-043/D-044** лежат незакоммиченными: `M AGENTS.md`, `M docs/decisions-log.md` — их надо закоммитить **отдельным `docs:`-коммитом**, не смешивать с фичей адаптера.
- `docs/36` (ТЗ) — untracked, тоже закоммитить. `apps/web/AGENTS.md` — untracked leftover, решить (коммитить или удалить).

## 5. Следующие шаги (приоритет)

1. Завершить RegCloud адаптер + benchmark (по `docs/36`): не ослаблять `assertTransferAllowed`, не подключать в production-путь, O-002 не трогать.
2. **Мониторинг стоимости/скорости моделей** (запрос владельца): персист `inputTokens/outputTokens/durationMs/cost` в `AiGeneration` (+ тонкий отчёт); позже Prometheus/OTEL + дашборд (`docs/25`). — это попросят сделать следующим в новом чате.
3. Phase 9 (admin grant, TTL ≤ 60 мин).
4. Phase 8 (drafts).
5. Phase 6B (vector) — после Gate B.
6. Phase 10/11 (workspace delete, аудит 1 год) → Phase 12 (prod РФ).

## 6. Ворота для владельца (не код, определяют прод)

- O-002 юр.допуск провайдера (152-ФЗ, адвокатская тайна, отсутствие трансграничной передачи) — начать немедленно.
- O-003 хостер, O-001 модель (по benchmark), Gate B embedding, O-006 источники.

## 7. Конвенции и правила

- Trunk-based, короткие ветки, PR-per-срез; типы `feat|fix|refactor|test|docs|chore`.
- Docs — addendum-only (`PROPOSED`); не менять смысл `Document.status=ready`; не закрывать O-002/O-006/Gate B/FILE-009/DEC-05 самостоятельно.
- Synthetic-only до O-002; секреты вне репозитория.
- DoD: `pnpm -r build`, `pnpm --filter @spectre/web lint:all`, `pnpm --filter @spectre/db validate`, `pnpm test` (чистая БД, RLS не skip).

## 8. Ключевые файлы

- `docs/35-phase6a-fts-search-implementation-specification.md` — поиск (реализован).
- `docs/36-ai-provider-adapter-and-benchmark.md` — адаптер+benchmark (в работе).
- `tasks/quality-remediation-plan.md`, `docs/CURSOR-INSTRUCTIONS-QUALITY-REMEDIATION.md` — закрытый план качества.
- `docs/decisions-log.md` — источник истины (D-001…D-044, W-001…W-020, O-001…O-013).
