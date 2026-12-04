# Текущее состояние кодовой базы (AS-IS)

**Статус:** CONFIRMED как снимок scaffold на дату ниже; не заменяет продуктовые спецификации и не утверждает MVP.  
**Дата снимка кода:** 2026-11-25 (quality S1–S16; chat UI; DocumentVersion v1; P0-01…P0-06)  
**Сверка статусов решений:** 2026-11-26 (W-001–W-020, W-014a, **D-024**, **D-025–D-042**). D-042 (`APP_ENV`) и D-036 (вход через `spectre_auth`) включены. Код S0/S7/S8/S10 на эту дату не менялся. Bootstrap и проверка runtime-роли по-прежнему смотрят на `NODE_ENV`. Приглашения, аудит и постановка job всё ещё на migrator.  
**Уточнение 2026-12-04 (QR2-S01):** шлюз API fail-closed по D-046. Чат-воркер при валидном external opt-in остаётся Synthetic до QR2-S05. O-002 не закрыт.
**Уточнение 2026-12-04 (QR2-S02 / D-047):** подтверждённое удаление документа можно чистить сразу. `purgeAfter` равен `requestedAt`. `purgedAt` ставится только после подтверждённого удаления объектов и транзакции БД. Цикл очистки сидит в `worker:ai`; дедлайн 24 часа не исполняется сам, если процесс или `purge:deletions` не запущены. Локальный диск, не бэкапы и не S3.
**Источник истины по решениям:** `docs/decisions-log.md`  
**План:** `tasks/roadmap.md` / `tasks/plan.md`. Долги Фазы 2: `tasks/phase2-debt.md` (confirmer по D-039 ещё не в коде, email, Chromatic…).

Этот документ описывает **только то, что реально есть в репозитории**. Спецификации в `docs/00–25` могут описывать целевое MVP шире; если код ещё не реализован — ниже явно указано «не реализовано».

Исполняемые спеки: Phase 5 Chat `docs/32` (**PROPOSED**; 5A–5B API + thin chat UI в коде), Phase 6 RAG `docs/33`, audit gaps `docs/34`, инструкция `docs/CURSOR-INSTRUCTIONS-PHASE5-6.md`. Трекер: `tasks/phase5-6-gaps.md`.

## 1. Что это за репозиторий сейчас

Исполняемый **scaffold монорепо** (не готовый MVP): pnpm workspace, NestJS API, Next.js web, пакеты доступа и AI Gateway, Prisma, серверные сессии. API-процесс публикует Outbox в BullMQ `ai-jobs`; потребляет очередь отдельный процесс `worker:ai`.

| Утверждение | Статус в коде |
|---|---|
| Стек D-008 (Next.js, NestJS, PostgreSQL, Prisma, Redis/BullMQ) | Каркас есть; API и web поднимаются локально |
| SyntheticAIProvider (D-012, D-046) | Реализован; внешнего OpenAI SDK нет. По умолчанию synthetic. Полный opt-in собирает `RegCloudProvider` только для D3 и только `https://ai.reg.cloud/v1`. Чат-воркер этот шлюз пока не использует |
| Client / Matter (D-009) | Prisma-модели есть; HTTP CRU+list для Client/Matter через `@spectre/access` + Prisma (hard delete нет) |
| Сессии / User / Membership | Scaffold: email+password login, HttpOnly cookie, `ACTOR_CONTEXT` из Session |
| CSRF (W-014 / W-014a) | Origin allowlist (`WEB_ORIGIN`) + double-submit (`spectre_csrf` + `X-CSRF-Token`); login выдаёт CSRF cookie |
| Bootstrap первой Org (W-012) | CLI `bootstrap:dev` (dev-only, идемпотентный) |
| Invitations (W-012 / D-028) | Prisma + HTTP create/list/resend/revoke/accept; TTL `INVITE_TTL_HOURS` default 72h; email stub. `devToken` в ответе только для dev/test или `INVITE_DEV_TOKEN_ENABLED=1`, и никогда при `APP_ENV` production/staging/preview (**D-042**) |
| MFA / SSO (O-008) | **Не реализовано** |
| Workspace как сущность | Prisma + `WorkspaceAccess` + HTTP; content-visible list — single SQL; cursor pagination (**D-026**) |
| PostgreSQL RLS (W-020) | Org GUC на tenant tables; **documents** + **conversations/messages/ai_generations** — workspace + PRIVATE/WORKSPACE ACL; **users/sessions/organizations** — FORCE RLS для `spectre_app`. Вход и сессия — роль `spectre_auth` и `SECURITY DEFINER` (**D-036**). Приглашения, аудит и постановка job всё ещё через migrator. Grant policies нет (**W-020 не полный**) |
| Chat (5A–5B) | Models+RLS+ACL; HTTP chat; Outbox; `ChatJobProcessor` остаётся Synthetic до QR2-S05, даже если шлюз API — RegCloud; ContextSnapshot/Item + MessageSource (conversation_only); **thin chat UI** on project Чаты tab; **нет** DocumentVersion docs in context |
| Загрузка документов | Two-phase `uploading`→blob→`uploaded`; disk temp multipart; DOCX CD walk + PDF `/Encrypt` reject; enqueue extract. Hard delete только `uploading`. Подтверждённое удаление прячет документ сразу (`deletion_pending`, без `storageKey` в чтении) и пишет `deletion_journal`. Физическая очистка доступна сразу (`purgeAfter = requestedAt`) только из `deletion_pending`; дедлайн — 24 часа (**D-038** / **D-047**). `purgedAt` только после подтверждённых объектов и транзакции БД. Чужой статус при открытом журнале не стирает файл. Без второго user id удаление не выполняется (**D-039**). Матрица confirmer и удаление Workspace — Phase 10 |
| AIJob + ai-jobs worker | Prisma `AIJob` / `DocumentExtraction`; BullMQ `ai-jobs`; one dispatcher (`worker:ai`); extract outbox + BullMQ retry (max 3); scan/`NO_TEXT_LAYER` → failed without retry (**D-031**) |
| Rate limit / audit | Redis fixed window `INCR`+`EXPIRE` (login/upload/ai/invite). Local/CI без Redis — fail-open. `APP_ENV=production` не стартует без `REDIS_URL`; ошибка Redis на защищённом бакете — `503 RATE_LIMIT_UNAVAILABLE` (**D-040**). Thin `audit_events` (login/logout/upload/download, без content) |
| Admin content-grant | **Не реализован** |
| FILE-010 AV / delete confirmer | AV не реализован (FILE-010 OPEN). O-012 закрыт **D-039**: нет независимого confirmer — удаление документа и Workspace не выполняется. Полный флоу confirmer не реализован |

## 2. Структура монорепо

```
spectreAI/
├── .github/workflows/ci.yml  PR/main: migrate + pnpm test (Postgres + Redis services)
├── apps/
│   ├── api/          @spectre/api    NestJS, префикс /api/v1, порт 3000
│   └── web/          @spectre/web    Next.js 16.4.6 shell, порт 3001
├── packages/
│   ├── access/       @spectre/access Client/Matter/Workspace/Document/Conversation ACL
│   ├── ai-gateway/   @spectre/ai-gateway Synthetic по умолчанию; RegCloud только в шлюзе API при полном D-046 opt-in
│   └── db/           @spectre/db     Prisma 7 schema + migrations
├── docs/             Канонические спецификации и этот AS-IS снимок
├── tasks/            План и чеклист текущей итерации
├── docker-compose.yml  Postgres (pgvector/pg16) + Redis 7 (только local)
├── .env.example
├── AGENTS.md
└── package.json      pnpm@9, Node >= 22
```

Корневые скрипты:

| Команда | Назначение |
|---|---|
| `pnpm install` | Установка workspace |
| `pnpm test` | Рекурсивно `test` во всех пакетах, где есть скрипт |
| `pnpm build` | Рекурсивно `build` |
| `pnpm dev:api` | API на `:3000` |
| `pnpm dev:web` | Web на `:3001` |
| `docker compose up -d` | Локальные Postgres + Redis |
| `pnpm --filter @spectre/db validate` | `prisma validate` |

## 3. Приложения

### 3.1 `@spectre/api` (`apps/api`)

**Точка входа:** `src/main.ts` — NestFactory, `cookie-parser`, глобальный префикс `api/v1`, порт из `PORT` (по умолчанию 3000).

**Модуль:** `src/app.module.ts`

| Компонент | Путь | Поведение |
|---|---|---|
| Health | `src/health/health.controller.ts` | `GET /api/v1/health` → `{ status: "ok" }` |
| Auth | `src/auth/*` | login / logout / me; SessionService; REQUEST-scoped `ACTOR_CONTEXT` |
| Clients | `src/clients/*` | list/create/get/patch под `ActorGuard`; Prisma store + `ClientAccess` |
| Matters | `src/matters/*` | list/create/get/patch под `ActorGuard`; Prisma store + `MatterAccess` |
| Workspaces | `src/workspaces/*` | list/create PERSONAL\|TEAM/get/patch, members, matter links под `ActorGuard` + `WorkspaceAccess` |
| Documents | `src/documents/*` | list/upload/get/download; two-phase upload; extract enqueue; workspace FTS search; `LocalObjectStorage`; disk multipart |
| Worker | `src/worker/ai-jobs-worker.ts` | One BullMQ consumer for `document.extract`, `chat.generate`, and `document.search_publish`. Extract retries use BullMQ backoff; parser errors are not `timed_out`. A `running` extract older than the 120s lease is reclaimed or `timed_out`, so the document does not stay `processing`. Before the final write, chat and extract re-check that the actor still has an active organization membership; extract also re-checks the uploader's content-write role. A revoke ends the job as `failed` / `ACL_REVOKED` and does not publish the answer or the extraction. After a successful extract the worker enqueues `document.search_publish` for that version. The publish job sets `searchEligible` only when the version is still current, the text is non-empty, and the uploader may still write. A failed publish leaves the document `ready` and the flag false |
| Chat | `src/chat/*` | Conversations/messages/generations HTTP; Outbox publisher claims one row; ChatJobProcessor claims one running attempt (30s lease). History is the last 50 unambiguous messages at or before `userMessageId`, then trimmed to an 8000-character input budget. One assistant message per generation. Успешный прогон пишет `inputTokens`/`outputTokens`/`durationMs`/`cost`/`costCurrency` в `AiGeneration` |
| Audit | `src/audit/*` | Thin `audit_events` append. Runtime: SELECT/INSERT своей org, без UPDATE/DELETE. `system_event` (нет org, в том числе logout без сессии) не виден ни одному тенанту. Logout с сессией пишет `organizationId`. |
| Org members | `src/organizations/*` | `GET …/members` (SEC-01); `PATCH …/members/:userId` owner→admin\|member (SEC-03 thin); runtime RLS |
| Invitations | `src/invitations/*` | Org Owner invite CRUD-lite + accept; migrator store; TTL config |
| AI | `src/ai/*` | `GET /api/v1/ai/provider`, `GET /api/v1/ai/usage` (тонкий отчёт стоимости/скорости по `AiGeneration`), `POST /api/v1/ai/generate` |
| Ошибки | `src/http/api-exception.filter.ts` | Единый JSON `{ error: { code, message, requestId } }` |
| Prisma | `src/db/prisma.service.ts` | `createPrismaClient` из `@spectre/db`; runtime role проверяется на старте; `$disconnect` на destroy |
| Очередь | `src/queue/*`, `AppModule` | Имя `ai-jobs` и фабрика очереди. В `AppModule` зарегистрированы `OutboxPublisherService` и `ChatJobProcessor`, не только имя. HTTP-процесс публикует outbox; очередь потребляет отдельный `worker:ai` (`start-ai-jobs-worker`) |

**Хранилище Client/Matter/Workspace в API:** Prisma stores + actor-scoped GUC wrappers + `ClientAccess` / `MatterAccess` / `WorkspaceAccess` (не матрица `docs/07`). E2e: cross-org `404`, чужой `clientId`/`matterId` → `422`, bad visibility → `422`.

**Аутентификация (scaffold subset `docs/12`, не полный MVP):**

- `POST /auth/login` — email + password + `organizationId`; argon2id; cookie `spectre_sid` (HttpOnly, SameSite=Lax); в БД только SHA-256 хеш токена.
- `organizationId` актёра берётся из `Session` (+ повторная проверка активного membership), не из заголовков/тела клиента.
- Без валидной сессии защищённые маршруты → `401` / `UNAUTHENTICATED`.
- TTL сессии scaffold: 7 суток абсолютных (не CONFIRMED в journal).
- MFA/SSO, register, recovery — **не реализованы**; invitations HTTP + CSRF (**W-014a**) — есть (см. таблицу HTTP).

### 3.2 `@spectre/web` (`apps/web`)

Next.js App Router + **FSD (D-023)**: `app` / `widgets` / `features` / `entities` / `shared`.

- Явная метка synthetic/test: `shared/ui` на `/`, `/login`, `/system` (D-012).
- `/login` — `widgets/auth-layout` + `features/login` (RHF + Zod) → `POST /auth/login` (email, password, organizationId); split story/form как в designSpectreAI; без product shell.
- `/` — `widgets/app-shell` + `widgets/home-overview`: product chrome; `GET /auth/me` (+ `organization.name`) + краткий список Workspace; 401 → `/login`; Make profile menu (имя из email до User.name, org name, logout).
- `/projects` — `widgets/workspace-list` + `features/create-workspace`: `GET/POST /workspaces` (PERSONAL|TEAM); страница передаёт `limit` и `cursor`, «Показать ещё» догружает следующую страницу. UI-фильтры `?visibility=` / `?q=` и клиентский поиск идут по загруженным страницам; пока `nextCursor` есть, счётчик говорит «есть ещё», а не что это полный набор. Create modal с опциональными Client/Matter.
- Command palette — `features/search-workspaces` в `widgets/app-shell`: попап поиска проектов (Ctrl/Cmd+K), клиентский матч по name/client/matter из загруженных страниц (не server search API). «Все результаты (N)» только когда страниц больше нет; иначе «Показать ещё» и «найдено в загруженных».
- `/projects/[workspaceId]` — full-bleed sticky Make `ProjectBar` (на всю ширину main); тело страницы centered `max-width: 1040`; switcher→palette, Доступ/Участники, ⋮, tabs; Чаты → Make-aligned `ChatWorkspace` (ask bar + rows → ChatScreen thread/composer; PRIVATE|WORKSPACE; Synthetic poll; без materials picker); Документы → Make library (сводка, фильтры, таблица, диалог загрузки, карточка файла со скачиванием и просмотром PDF/TXT); Access → Make Members page (1240, back «К проекту», table + sticky role guide; TEAM upsert/revoke); Переименовать → edit + matters; research/drafts disabled. Анализ рисков, переименование, удаление и «обсудить документ в чате» на карточке выключены.
- AppShell `.content` — full main column (без max-width); ограничение 1040 на widget `.page` / project `.body` (как Make); sidebar: collapse без overflow текста, footer avatar+имя+org, fixed profile popup. На ширине ≤1279px сайдбар сворачивается, основная колонка остаётся на экране (не скрывается).
- `shared/ui` kit (D-024): Button, Input, Select (forwardRef + RHF), Icon, IconButton, Badge, Dialog, StateCard, Avatar, TextAction, SearchField, Eyebrow, PageHead, Page — adopted across shell / home / lists / org / members / forms / details / auth; helpers `displayNameFromEmail` / `orgRoleLabel` / `statusLabel` in `shared/lib`. Статусы списков (проект, клиент, дело, документ) показываются по-русски. Org invite UI lives in `widgets/organization-invites` (not unused `CreateInvitationForm` / `InvitationActions`). Срок приглашения берётся из `expiresAt`; в тексте до создания указан серверный default 72 часа, не 7 дней.
- **UI-референс:** каталог `designSpectreAI/` (Figma Make) — только визуальный/IA ориентир. В runtime `@spectre/web` **не** импортируется. UI «Проект» = API/сущность **Workspace**. Перенос — переписывание под FSD + SCSS Modules (D-023/D-024), не копипаст прототипа (Tailwind, hash-routing, demo-context, `sim`).
- `/matters`, `/matters/[id]` — list/create/edit Matter (`GET/POST/PATCH`).
- `/clients`, `/clients/[id]` — list/create/edit Client (`GET/POST/PATCH`).
- `/documents` — тот же каркас библиотеки проекта: выбор Workspace, таблица, загрузка PDF/DOCX/TXT, поиск по имени и опубликованному тексту, скачивание и просмотр PDF/TXT. OCR, анализ рисков и чат с файлом не подключены.
- `/organization` — Make Organization page (1240): boundary banner, staff search/list with avatars, Owner invite dialog + invite table (resend/revoke); role patch admin|member (SEC-01/SEC-03). Admin grant / offboard / TEAM admin list — не в этом срезе.
- `/invite/accept` — принять приглашение (токен + пароль для нового пользователя; существующий — с сессией, без пароля); без product shell.
- Matter/Workspace edit forms: optional `clientId` link/unlink (CRM + WS-07).
- `entities/matter`, `entities/client`, `entities/document`, `entities/invitation`, `entities/org-member`, `entities/conversation`, `entities/message`, `entities/ai-generation` — list/detail/create/update (+ invite mutate / upload / chat send+poll).
- `/system` — `widgets/system-map`: снимок возможностей (не live health и не опрос сервера). Карточки проектов, приглашений, чата и документов совпадают с текущим scaffold.
- Сессия: `entities/session`. Workspace: `entities/workspace` (типы, API, Query).
- Browser `fetch` на `/api/v1/*` с `credentials: "same-origin"` + CSRF header на мутациях; FormData upload без JSON Content-Type; rewrite в `next.config.ts` на `API_ORIGIN` (по умолчанию `http://localhost:3000`).
- Линтеры: ESLint + Steiger FSD + Stylelint (включая system-map SCSS).
- Стили AS-IS: SCSS-токены (визуально близки к референсу `designSpectreAI`); `shared/ui` kit выше; shell/home/workspace-list/workspace-detail/system-map на SCSS Modules.
- Тесты AS-IS: Vitest + RTL (Button, schemas, AppShell). Storybook 10 + stories `shared/ui`; Chromatic addon/CLI (publish — `CHROMATIC_PROJECT_TOKEN`). Playwright smoke: unauth `/` → `/login`; login → home (Postgres + bootstrap + `E2E_ORGANIZATION_ID`). CI `web-e2e`: bootstrap JSON file + direct API login preflight before Playwright; Chromatic publish ещё нет.
- Нет регистрации, recovery, MFA, ownership transfer, OCR success; chat UI thin (conversation_only + Synthetic; без DocumentVersion picker / OpenAI / streaming).

## 4. Пакеты

### 4.1 `@spectre/access`

Публичный API: Client/Matter org-isolation + **`WorkspaceAccess`** (S2) + **`DocumentAccess`** (Phase 3) + **`ConversationAccess`** (Phase 5A-1).

- Client/Matter: чужой id → `null`; create штампует `organizationId` актёра.
- Workspace: content (PERSONAL owner / TEAM owner+member) отдельно от member-management (Workspace Owner **или** Org Owner/Admin без content read, **W-008**). Контент-роль не выдаётся себе и другому org owner/admin; цель вне активных членов своей организации — `422` (**D-037**).
- Create Workspace: PERSONAL (default) или TEAM (**W-002**).
- Document: org isolation на store; Workspace content ACL применяет API (`canReadContent` / `canMutateContent`) до list/upload/download.
- Conversation: PRIVATE → только `ownerUserId` при workspace content access; WORKSPACE → active content members; mutate OWNER/EDITOR; Org Admin without membership → null.
- Hard delete **нет**. Grant ACL — ещё нет.

### 4.2 `@spectre/ai-gateway`

- Константа статусов AIJob (D-011): `queued|running|succeeded|failed|cancelled|timed_out`.
- `SyntheticAIProvider.generateText` — in-process echo. It does not classify data and does not call the network.
- `classifyUntrustedText()` — chat and posted text are `D3`. A client `dataClass` is not used.
- `assertTransferAllowed` — наружу только D3 на уже собранном RegCloud (D-046). Synthetic in-process по-прежнему принимает известные классы, включая D4 и `synthetic_fixture`. Неизвестный класс — `AI_DATA_POLICY_BLOCKED`. O-002 не закрыт. Вставленный в текст документ или секрет не распознаётся.
- `resolveAiRouting` / `createGatewayFromEnv` — `AI_EXECUTION_MODE` (unset/synthetic/external) и `AI_PROVIDER` (unset/synthetic/regcloud) проверяются отдельно. RegCloud собирается только при ключе и непротиворечивом external-запросе. Неполный opt-in остаётся Synthetic и даёт код причины без ключа. Неизвестное значение, конфликт флагов и любой `REGCLOUD_BASE_URL`, кроме `https://ai.reg.cloud/v1`, — `AI_CONFIG_INVALID` до сети. Фактический режим фиксируется экземпляром шлюза и не перечитывает `process.env` на generate.
- Штатная фабрика конструирует только `SyntheticAIProvider` или `RegCloudProvider`. Объект с произвольным `providerId` получает `AI_PROVIDER_NOT_ALLOWED` и не вызывается.
- `RegCloudProvider` ходит только на `https://ai.reg.cloud/v1`, с `redirect: "error"`. Прямой `generateText` для не-D3 и `listModels` с другим URL не вызывают fetch. Ошибка провайдера — `AI_PROVIDER_ERROR` без тела ответа и без ключа. `cost` считается по таблице цен (`pricing.ts`, ₽/1M токенов, «verify»). Неизвестный usage по-прежнему может стать 0 (COST-01, не этот срез). Embedding/rerank нет.
- API-процесс логирует свой маршрут и не описывает им чат-воркер. `POST /ai/generate` во внешнем режиме — техническое испытание до QR2-S04/S05, не пилот. Воркер валидирует тот же конфиг и при ошибке не стартует; `ChatJobProcessor` остаётся Synthetic.
- `pnpm --filter @spectre/ai-gateway benchmark` — фикстуры остаются `synthetic_fixture` и не переклассифицированы. Скрипт выходит с кодом 2 до любого HTTP, включая `listModels`, пока нет отдельного допуска QR2-S08. Живой прогон не в CI. Веса юридической оценки не утверждены.

### 4.3 `@spectre/db`

- Prisma 7, URL в `prisma.config.ts`, клиент генерируется в `src/generated`.
- `createPrismaClient({ purpose: "migrator" | "runtime" })` + `withActorContext` (GUC в interactive tx).
- Модели: … **Conversation**, **Message**, **AiGeneration**, **OutboxEvent**, **ContextSnapshot**, **ContextSnapshotItem**, **MessageSource**. `AiGeneration` хранит usage-метрики успешного прогона (`inputTokens`/`outputTokens`/`durationMs`/`cost`/`costCurrency`; `cost=0` для synthetic, для Рег.облака — по таблице цен).
- `Matter.workspaceId` legacy nullable без FK; связи Matter↔Workspace — `WorkspaceMatter`.
- Миграции: … **`20261112200000_phase5a2_outbox`**; **`20261112230000_phase5b_context_snapshots`**; **`20261119000000_chat_one_assistant_per_generation`** (partial unique, no row deletes); **`20261126230000_phase6a_fts_search_tsv`** (stored `search_tsv` + GIN, не поле Prisma, первые 200000 символов); **`20261202120000_ai_generation_usage_metrics`** (5 nullable колонок usage на `ai_generations`, без изменения RLS).
- RLS: org GUC; **documents** + **chat** workspace/PRIVATE ACL; snapshots/items/sources inherit conversation/message ACL; **outbox_events** org-scoped. **`20261120120000_auth_table_rls`** и **`20261120123000_auth_table_column_privileges`:** FORCE RLS на `users` / `sessions` / `organizations` для runtime (self или членство своей org; своя сессия в этой org; своя org). У `spectre_app` сняты INSERT/UPDATE/DELETE. SELECT на `users`/`sessions` — только явный список колонок, без `password_hash` и `token_hash` (колоночный REVOKE поверх табличного GRANT в PostgreSQL не сужает право). **`20261120220000_audit_events_append_only`:** у runtime нет UPDATE/DELETE на `audit_events`; политика не отдаёт `system_event` и чужую org. Default privileges больше не выдают UPDATE/DELETE на будущие таблицы. **`20261120230000_repair_document_version_backfill`:** повторный backfill version 1 / `current_version_id` с `SET LOCAL row_security = off` (идемпотентно, `search_eligible` остаётся false). Историческая Phase 6A миграция не переписывается.
- Auth bootstrap, invites, audit и постановка job — migrator (локальный superuser обходит FORCE RLS). Login и разбор сессии — `DATABASE_URL_AUTH` / `spectre_auth` (**D-036**). Tenant API — runtime + GUC; workers extract/chat — migrator + ACL re-check (chat). Runtime URL больше не подменяется `DATABASE_URL`. Перевод воркеров и приглашений с migrator — отдельный срез.
- Chat UI / DocumentVersion-in-context / grant — **нет**. JOB-012 / CTX-* journal rows remain OPEN.
- `created_by` на Client/Matter — ещё нет; Document имеет `uploadedByUserId` (**D-029** готов для будущего delete).

## 5. HTTP-контракт scaffold (фактический)

Префикс: `/api/v1`. Path-параметр, который не UUID, отвечает `404 NOT_FOUND` до запроса в БД — тем же кодом, что и отсутствующий ресурс, без текста Postgres. Для `400` / `409` / `413` / `429` фильтр сохраняет серверный `code` (токен `A-Z` / цифры / `_`) либо ставит `BAD_REQUEST`, `CONFLICT`, `PAYLOAD_TOO_LARGE`, `RATE_LIMITED`. Остальные неразобранные 4xx по-прежнему `HTTP_ERROR`.

| Метод | Путь | Auth | Успех | Ошибки |
|---|---|---|---|---|
| GET | `/health` | нет | `{ status: "ok" }` | — |
| POST | `/auth/login` | нет (CSRF token не требуется) | `{ user, organization }` + `spectre_sid` + `spectre_csrf` | `401`; `422`; `403 CSRF_REJECTED` (чужой Origin); `429 RATE_LIMITED` |
| POST | `/auth/logout` | cookie + CSRF | `{ ok: true }` + clear session/CSRF cookies | `403 CSRF_REJECTED` |
| GET | `/auth/me` | сессия | `{ user, organization }` | `401 UNAUTHENTICATED` |
| GET | `/ai/provider` | нет | `{ providerId, externalTransferEnabled }` — `synthetic`/`false` по умолчанию; `regcloud`/`true` при настроенном внешнем провайдере | — |
| POST | `/ai/generate` | сессия + CSRF + rate limit | `{ providerId, modelId, synthetic, text }` (сервер ставит `D3`; клиентский `dataClass` не используется) | `401`; `422`; `403 AI_DATA_POLICY_BLOCKED`; `429 RATE_LIMITED` |
| GET | `/ai/usage` | сессия | `{ from, to, items[] }` — агрегат по `(providerId, modelId, costCurrency)`: `requests`, `inputTokens`, `outputTokens`, `durationMsAvg`, `cost` (строка). Окно `from`/`to` (ISO), default 30 дней, cap 92 дня | `401`; `422` |
| GET | `/clients` | сессия | `{ items: Client[] }` | `401 UNAUTHENTICATED` |
| POST | `/clients` | сессия + CSRF | Client (`201`) | `401`; `403 CSRF_REJECTED`; `422` |
| GET | `/clients/:clientId` | сессия | Client | `401`; `404 NOT_FOUND` |
| PATCH | `/clients/:clientId` | сессия | Client | `401`; `404`; `422` |
| GET | `/matters` | сессия | `{ items: Matter[] }` | `401 UNAUTHENTICATED` |
| POST | `/matters` | сессия + CSRF | Matter (`201`) | `401`; `403 CSRF_REJECTED`; `422` (в т.ч. чужой/неизвестный `clientId`) |
| GET | `/matters/:matterId` | сессия | Matter | `401`; `404 NOT_FOUND` |
| PATCH | `/matters/:matterId` | сессия | Matter | `401`; `404`; `422` |
| GET | `/workspaces` | сессия | `{ items, nextCursor }` content-visible + cursor (**D-026**) | `401` |
| POST | `/workspaces` | сессия + CSRF | Workspace PERSONAL\|TEAM (`201`) | `401`; `403 CSRF_REJECTED`; `422` (bad visibility, чужой `clientId`) |
| GET | `/workspaces/:workspaceId` | сессия | Workspace | `401`; `404 NOT_FOUND` |
| PATCH | `/workspaces/:workspaceId` | сессия | Workspace (OWNER) | `401`; `404`; `422` |
| GET | `/workspaces/:workspaceId/members` | сессия | `{ items: Member[] }` | `401`; `404` |
| POST | `/workspaces/:workspaceId/members` | сессия | Member (`201`) | `401`; `404`; `422` |
| PATCH | `/workspaces/:workspaceId/members/:userId` | сессия | Member | `401`; `404`; `422` |
| DELETE | `/workspaces/:workspaceId/members/:userId` | сессия | Member (`REVOKED`) | `401`; `404` |
| GET | `/workspaces/:workspaceId/matters` | сессия | `{ items: [{ matterId }] }` | `401`; `404` |
| POST | `/workspaces/:workspaceId/matters` | сессия | `{ matterId }` (`201`) | `401`; `404`; `422` (чужой/missing matter) |
| DELETE | `/workspaces/:workspaceId/matters/:matterId` | сессия | `{ ok: true }` | `401`; `404` |
| GET | `/organizations/:organizationId/members` | сессия (same org) | `{ items: OrgMember[] }` | `401`; `404` |
| PATCH | `/organizations/:organizationId/members/:userId` | сессия Owner + CSRF | OrgMember (admin\|member) | `401`; `404`; `422` (owner/self/`owner` role) |
| GET | `/organizations/:organizationId/invitations` | сессия Owner | `{ items }` | `401`; `404` |
| POST | `/organizations/:organizationId/invitations` | сессия Owner + CSRF | Invitation (`201`, optional `devToken`) | `401`; `404`; `422` |
| POST | `/organizations/:organizationId/invitations/:id/resend` | сессия Owner + CSRF | Invitation | `401`; `404` |
| DELETE | `/organizations/:organizationId/invitations/:id` | сессия Owner + CSRF | Invitation revoked | `401`; `404` |
| POST | `/invitations/accept` | CSRF if session; new user: password | `{ organizationId, userId, role }` | `404`; `403`; `422` |
| GET | `/workspaces/:workspaceId/documents` | сессия + content read | `{ items, nextCursor }` | `401`; `404` |
| GET | `/workspaces/:workspaceId/search` | сессия + content read | `{ items: [{ documentId, documentVersionId, title, snippet, rank, createdAt }], nextCursor }` | `401`; `404`; `422` |
| POST | `/workspaces/:workspaceId/documents` | сессия + CSRF + content mutate; multipart `files` (disk temp) | `{ items }` (`201`); status → processing after enqueue | `401`; `403 CSRF`; `404`; `422`; `413 PAYLOAD_TOO_LARGE`; `429 RATE_LIMITED` |
| GET | `/documents/:documentId` | сессия + content read | Document (без `storageKey`) | `401`; `404` |
| GET | `/documents/:documentId/download` | сессия + content read | binary + disposition | `401`; `404` |
| POST | `/workspaces/:workspaceId/conversations` | сессия + CSRF + content mutate | Conversation (`201`) | `401`; `404`; `422` |
| GET | `/workspaces/:workspaceId/conversations` | сессия + content read | `{ items, nextCursor }` (ACL-filtered); `cursor` и `limit` листают дальше первой страницы | `401`; `404` |
| GET | `/conversations/:conversationId` | сессия + conversation ACL | Conversation | `401`; `404` |
| GET | `/conversations/:conversationId/messages` | сессия + conversation ACL | `{ items, nextCursor }` | `401`; `404` |
| POST | `/conversations/:conversationId/messages` | сессия + CSRF + mutate; `Idempotency-Key` and/or `clientMessageId` | `{ message, generationId, jobId, reused, synthetic }` (`201`) | `401`; `404`; `409 CONFLICT`; `422` |
| GET | `/ai-generations/:generationId` | сессия + conversation ACL | generation + `synthetic` + `contextSnapshotId`/`contextMode`/`sources[]` + usage (`inputTokens`/`outputTokens`/`durationMs`/`cost`/`costCurrency`) | `401`; `404` |
| POST | `/ai-generations/:generationId/cancel` | сессия + CSRF + mutate | `{ id, status, completedAt }` | `401`; `404` |

Тело Client: `{ id, organizationId, name, status }` (`status`: `active` \| `archived`).  
Тело Matter: `{ id, organizationId, title, clientId, workspaceId, status }` (`status`: `active` \| `archived`).  
Тело Workspace: `{ id, organizationId, ownerUserId, name, description, visibility, status, clientId }` (`visibility`: `PERSONAL` \| `TEAM`; `status`: `ACTIVE` \| …).  
Тело Member: `{ id, organizationId, workspaceId, userId, role, status }` (`role`: `EDITOR` \| `VIEWER`; `status`: `ACTIVE` \| `REVOKED`).  
Тело Document: `{ id, organizationId, workspaceId, title, status, originalFileName, mimeType, byteSize, checksumSha256, uploadedByUserId, createdAt, updatedAt }`. После успешного upload+enqueue типично `processing`; `ready` / `processing_failed` после worker. `storageKey` **не** отдаётся. Имя файла из multipart приходит как latin1; перед записью и в ответе оно собирается обратно в UTF-8.  
`organizationId` / `ownerUserId` только из сессии. Hard `DELETE` Client/Matter/Workspace/Document **нет**. Удаление без второго confirmer запрещено решением **D-039**; в коде guard ещё не заложен.  
Поиск: `GET /workspaces/:workspaceId/search?q=&cursor=&limit=`. `q` обязателен, 1…512 символов, без NUL, иначе `422`. `limit` по умолчанию 20, максимум 50. Курсор по `(rank, createdAt, id)`. В выдаче только текущая версия с `searchEligible` и статусом вне `deletion_pending` / `deleted` / `archived`. Фильтр организации, workspace и чтения контента стоит в том же SQL (**D-032**). Чужой workspace — `404`. Сниппет — обычный текст, без `storageKey` и без полного `textContent`. Запрос и сниппет не логируются.  
Русский FTS — встроенный конфиг `russian` и `websearch_to_tsquery`, первые 200000 символов. Склонения одной лексемы находятся (`договор` / `договором` / `договоры`, `неустойка` / `неустойку`). Регистр не важен. Стоп-слова (`и`, `в`, `на`) отбрасываются; запрос только из них ничего не находит. Это не терминологический слой: `расторжение` не находит `расторгнуть` (основы `расторжен` и `расторгнут`), именительный `истец` не совпадает с `истца` / `истцом`, `поставить` не находит `поставку`. Юридические эквиваленты тоже не совпадают: `расторжение` и `отказ от исполнения`, `неустойка` и `штрафные санкции`, `исковая давность` и `срок для обращения в суд`. Набор из 25 синтетических запросов — `packages/db/src/fts-golden.test.ts`.  
Локальный storage: `DOCUMENT_STORAGE_ROOT` — scaffold (**O-003**). API и `worker:ai` используют один каталог; отсутствующий корень даёт `STORAGE_ROOT_UNAVAILABLE` и не считается удалённым объектом. Worker: `worker:ai` (Synthetic chat only; `worker:extract` и `worker:chat` — тот же dispatcher) также запускает очистку документов сразу и затем каждые 15 минут. Outbox publisher drains `chat.generate`, `document.extract`, and `document.search_publish`. Sweeper: `sweep:uploading`. Ручная очистка: `purge:deletions`. Успешный extract сам не ставит `searchEligible` (**D-034**); это делает `document.search_publish`. Extract и publish не возвращают `deletion_pending` в `ready` и не включают такой документ в поиск.
Extract caps scaffold (**D-030**): 300 pages / 2M chars / 120s / maxAttempts 3. AV (**FILE-010**) не включён.

**CSRF (W-014a):** mutating методы (кроме `POST /auth/login`) при наличии session/CSRF cookie требуют заголовок `X-CSRF-Token` = cookie `spectre_csrf`. Если `Origin`/`Referer` присутствует — должен входить в `WEB_ORIGIN`. Отсутствие обоих заголовков допускается для non-browser tooling (e2e). Ошибка: `403 CSRF_REJECTED`. При `APP_ENV=production` пустой `WEB_ORIGIN` → процесс не стартует. Cookie `Secure` у сессии и CSRF тоже только при `APP_ENV=production` (**D-042**). `NODE_ENV` это не включает.

Тело `POST /auth/login`:

- Обязательные: `email`, `password`, `organizationId` (UUID).
- Одинаковый `401` при неверных credentials / неактивном аккаунте / отсутствии membership (без enumeration).
- Ответ не содержит пароль, хеш или сырой session token.

Тело `POST /ai/generate` (требует сессию):

- Обязательные строки: `operationId`, `dataClass`, `content`. Значение `dataClass` клиента игнорируется; сервер классифицирует текст как `D3` и исполняет его только in-process.
- Лимиты парсера: `operationId` ≤ 128, `content` 1…2000 символов.
- Неизвестный класс блокируется (`AI_DATA_POLICY_BLOCKED`). Внешняя передача — opt-in через конфигурацию провайдера (D-046), без текста в ошибке.

Формат ошибки:

```json
{
  "error": {
    "code": "NOT_FOUND",
    "message": "Resource not found",
    "requestId": "<uuid>"
  }
}
```

Сообщения 5xx не раскрывают внутренности (`INTERNAL_ERROR`).

### Сверка с каноном (не молчать о расхождениях)

| Канон | Статус канона | Факт в коде | Вердикт |
|---|---|---|---|
| `docs/decisions-log.md` O-008 MFA/SSO | OPEN | Нет MFA/SSO | Соответствует OUT OF SCOPE |
| `docs/12` §5.1 способ входа | **CONFIRMED W-011** | Scaffold: email+password+organizationId (без email verify) | Продуктовый способ совпадает; verify email — **OPEN**; MFA/SSO не в MVP (**W-013** / **O-008**) |
| `docs/12` §5.2 алгоритм login | PROPOSED детали | Шаги 1–7 есть; успешный вход пишет `audit_events` (`auth.login`, без пароля и текста) | Соответствует scaffold |
| `docs/12` §5.3 `GET /auth/me` | PROPOSED иллюстрация `organizations[]` + `emailVerified` | Фактически: одна `organization` `{ id, name, role }` (из Session) без `emailVerified` / User.name | **OPEN** форма DTO до утверждения полного `docs/12` |
| `docs/12` §5.4 актёр из сессии | принцип | Cookie→Session→membership; клиентский org игнорируется | Соответствует |
| `docs/12` §6.1 cookie | PROPOSED | HttpOnly, SameSite=Lax, Secure в production, Path=/ | Соответствует scaffold |
| `docs/12` §6.2 TTL 7d + idle 24h | PROPOSED | Только абсолютные 7d; idle timeout нет | Idle — OPEN / не реализован |
| `docs/12` §6.4 logout | PROPOSED | Revoke + clear cookie, идемпотентно; пишет `auth.logout` | Соответствует scaffold |
| `docs/12` §6.5 logout-all | PROPOSED | Нет | OUT OF SCOPE |
| `docs/12` §7 CSRF | **W-014** + **W-014a** | Origin allowlist + double-submit; SameSite=Lax доп. слой | Соответствует scaffold S4a |
| `docs/21` same-origin API | PROPOSED detail | Next rewrite `/api/v1` → Nest | Соответствует локальному scaffold |
| `docs/21` / **D-023** FSD | CONFIRMED | Слои app/widgets/features/entities/shared + Steiger/ESLint | Соответствует scaffold login |
| `docs/21` / **D-024** quality bar | CONFIRMED | SCSS Modules, `shared/ui`, RHF+Zod, Query, Vitest/Storybook/Chromatic/Playwright | CI Playwright smoke; Chromatic publish gate нет |
| `docs/11` префикс `/api/v1`, коды ошибок | — | `/api/v1`, `UNAUTHENTICATED` / `NOT_FOUND` / `VALIDATION_ERROR` | Согласовано |
| `docs/11` карта `clients`/`matters` | PROPOSED GET/POST (+ GET by id) | Есть также PATCH; DELETE нет | PATCH — scaffold extension; DELETE OUT OF SCOPE |
| `docs/06` `created_by` на Client/Matter | PROPOSED | Поля в Prisma нет | OPEN / отложено |
| `docs/07` ACL / Workspace для содержимого | PROPOSED | Любой active membership org видит/меняет Client/Matter своей org | Scaffold org-isolation; **не** закрывает матрицу §6 |
| `docs/11` API-002 механизм auth | частично | Cookie + **W-011** + CSRF **W-014a** | Invitations / MFA — ещё нужны |

## 6. Инфраструктура локальной разработки

`docker-compose.yml` (только local):

- Postgres: образ `pgvector/pgvector:pg16`, user/password/db `spectre`, порт `5432`.
- Redis: `redis:7-alpine`, порт `6379`.

`.env.example`: `APP_ENV` (**D-042**; пусто = development), `DATABASE_URL` (migrator), `DATABASE_URL_RUNTIME` (`spectre_app`), `DATABASE_URL_AUTH` (`spectre_auth`, **D-036**), `REDIS_URL`, `PORT`, `API_ORIGIN`, `WEB_ORIGIN` (CSRF), optional `INVITE_DEV_TOKEN_ENABLED`, optional `BOOTSTRAP_*` (dev-only W-012), optional `DOCUMENT_STORAGE_ROOT`, commented `REGCLOUD_API_KEY` / `REGCLOUD_BASE_URL=https://ai.reg.cloud/v1` / `AI_EXECUTION_MODE` / `AI_PROVIDER` (opt-in D-046, no real key). Чужой URL или конфликт флагов не даёт процессу стартовать. Файл `.env` не коммитится. Каталог `.data/` в `.gitignore`. Пароли compose/runtime/bootstrap — не для shared/production. Opaque DB sessions (без отдельного signing secret).

## 7. Тесты (что покрыто)

| Место | Что проверяет |
|---|---|
| `packages/access` | Client/Matter/Workspace/Document + ConversationAccess PRIVATE/WORKSPACE unit tests |
| `packages/ai-gateway` | Synthetic in-process по умолчанию; внешняя передача opt-in (`createGatewayFromEnv`: ключ + external-режим); ошибка провайдера без тела ответа и без ключа; benchmark fixtures только `synthetic_fixture`; неизвестный класс блокируется; статусы AIJob; нет OpenAI SDK |
| `apps/api` e2e | health, provider; 401 без cookie; CSRF Origin/header reject; Client/Matter/Workspace CRU+list; TEAM create; members + matter links; Document upload/list/download; чужой workspace/document → 404; bad type → 422; чужой clientId/matterId → 422; generate/block/validation |
| `apps/api` unit | file magic/limits (PDF/DOCX/TXT); bootstrap; queue name |
| `apps/api` bootstrap unit | guards + idempotent Org/Owner create; refuse foreign owner on same org |
| `apps/api` queue unit | имя `ai-jobs`, разбор Redis URL |
| `@spectre/db` | `prisma validate` + RLS harness под runtime role. Локально без БД тесты пропускаются. В CI (`CI=true`) пропуск запрещён, и прогон падает, если выполнилось меньше 20 RLS-тестов |

E2e требуют поднятый Postgres (`docker compose`) и применённые миграции (`pnpm --filter @spectre/db migrate:deploy`).

## 7.1. CI (GitHub Actions)

Workflow: `.github/workflows/ci.yml`.

| Триггер | Поведение |
|---|---|
| `pull_request` (любой) | job `test`: install → migrate → `pnpm test`; job `web-e2e`: migrate → bootstrap (`BOOTSTRAP_OUT_FILE`) → API login preflight (Origin; tear down :3000) → Playwright Chromium smoke; job `typecheck`: web `tsc --noEmit` и api `tsc --noEmit`; job `db-validate`: `prisma validate`; job `lint`: web `lint:all` (ESLint, Steiger, Stylelint) |
| `push` в `main` | то же |

Сервис: `pgvector/pgvector:pg16` (`spectre` migrator) и `redis:7`. Env также задаёт `DATABASE_URL_RUNTIME` для `spectre_app` (роль создаётся миграцией) и `REDIS_URL`. При `CI=true` пакет базы не пропускает RLS-тесты и требует не меньше 20 выполненных. Отдельные jobs `typecheck`, `db-validate` и `lint` (`lint:all`) уже есть (**D-041**). `next build` и Chromatic publish как gates **ещё не** подключены. Required checks в branch protection — действие владельца.

## 8. Явно не реализовано (ожидаемо по спецификациям, отсутствует в коде)

Не считать сделанным, пока нет кода и тестов:

- MFA/SSO (**O-008** / **W-013** — не в MVP), self-registration (**W-012** запрещает public self-reg), email verify, recovery, logout-all, session list.
- Email delivery provider для invitations; полный `docs/12` (password policy product confirmation, idle timeout, logout-all, session list).
- Hard delete Client/Matter/Workspace; полный W-020 (сверх текущих tenant/document policies); ACL матрица `docs/07` в коде; admin grant; ownership transfer.
- Chat UI polish / streaming / citations UX; document-backed chat context (snapshot tables 5B остаются conversation_only). Библиотека проекта показывает список, загрузку, скачивание и просмотр PDF/TXT; анализ рисков, переименование и удаление документа в UI не подключены. `DocumentVersion` v1 есть. Колонка `search_tsv` есть. `document.search_publish` ставит `searchEligible` после extract. Поиск workspace есть на `/documents` и на вкладке «Документы» проекта.
- Chunks; embeddings; pgvector/HNSW; hybrid retrieval/RRF (**Phase 6**; спека `docs/33` и срез `docs/35`; Gate B / FILE-009 OPEN). GIN по `document_extractions.search_tsv` уже есть. Workspace FTS отвечает `GET /workspaces/:workspaceId/search` и показан полем поиска в документах и в проекте. `ready` после extract не означает поиск, пока `document.search_publish` не поставил `searchEligible` (**D-033** / **D-034**). Словарь синонимов и точный поиск реквизитов не входят в 6A: см. ограничение русского `snowball` выше.
- LegalAct* / normative ingestion / temporal legal retrieval (**PROPOSED** пакет `docs/ai/retrieval/`; **O-006** OPEN) — в коде нет.
- OCR success path (**O-004**); production object storage (**O-003**).
- OpenAI adapter (запрещён до O-002; целевой провайдер D-015).
- Полный audit/WORM на год, метрики production, деплой в РФ (D-014 — требование, реализации нет).
- Удаление по D-019/D-020 в коде; workspace hard delete и guard «нет confirmer → отказ» (**D-039** подтверждён, не реализован).

## 9. Онбординг разработчика (минимальный путь)

1. Прочитать `AGENTS.md` → `docs/decisions-log.md` → `docs/DOCUMENTATION-GOVERNANCE.md`.
2. Прочитать `tasks/roadmap.md` (порядок работ и ворота вводных), затем этот файл и текущий `tasks/plan.md`.
3. `pnpm install` → `docker compose up -d` → скопировать `.env.example` в `.env`.
4. `pnpm --filter @spectre/db migrate:deploy` → `pnpm test` → `pnpm dev:api` / `pnpm dev:web`.
5. Перед фичей — канонический `docs/NN-*.md` области + правило документации кода (`.cursor/rules/07-code-documentation.mdc`).
6. Git: короткоживущая ветка → merge в `main` (`.cursor/rules/06-git-commits.mdc`).

## 10. Правило актуализации этого документа

При любом изменении публичного поведения scaffold (новый endpoint, пакет, модель Prisma, очередь, способ auth) **в том же изменении** обновить:

1. этот файл (разделы фактов);
2. README затронутого `apps/*` или `packages/*`;
3. при смене контракта API — сверку с `docs/11-api-conventions.md` (или вынести расхождение как OPEN).

Не записывать сюда целевое MVP как будто оно уже в коде.
