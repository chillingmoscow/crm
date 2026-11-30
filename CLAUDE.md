# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Стек

- **Next.js 15** (App Router, Server Components + Server Actions) + **React 19** + **TypeScript 5** (strict).
- **Supabase** (self-hosted на проде, локально через Supabase CLI/Docker) — auth, Postgres, storage, realtime. SSR-клиент через `@supabase/ssr`.
- **UI**: shadcn/ui + Radix + Tailwind v3, иконки `lucide-react`. Конфиг shadcn — `components.json` (alias `@/components`, `@/lib`, `@/hooks`).
- **Редактор знаний**: BlockNote 0.49 поверх TipTap 3 / ProseMirror.
- **Формы**: `react-hook-form` + `zod` (через `@hookform/resolvers`).
- **AI**: DeepSeek (KB slash-команды) и SiliconFlow (embeddings `Qwen/Qwen3-Embedding-0.6B`, 1024 dim; см. `src/lib/ai/siliconflow-client.ts` и memory `siliconflow_domain_policy.md`) — оба через `openai` SDK с custom baseURL, **только серверно**.
- **DaData**: юрлица и адреса по ИНН — **только серверно**, ключи `DADATA_API_KEY`/`DADATA_SECRET_KEY` (см. memory `dadata_policy.md`).
- **Менеджер пакетов**: pnpm 9 (lockfile `pnpm-lock.yaml`, CI использует `pnpm/action-setup@v4`).

Тесты — `node:test` (нативный test runner Node 22), файлы рядом с кодом как `*.test.mts`. Vitest/Jest нет.

## Команды

| Назначение | Команда |
| --- | --- |
| Dev-сервер (Turbopack) | `pnpm dev` |
| Прод-build | `pnpm build` (выставлен `--max-old-space-size=4096`) |
| Старт прод-build | `pnpm start` |
| Lint | `pnpm lint` |
| Type-check | `pnpm exec tsc --noEmit` |
| Локальный Supabase (Docker) | `pnpm db:start` / `pnpm db:stop` / `pnpm db:status` |
| Сброс локальной БД (применит миграции + `supabase/seed.sql`) | `pnpm db:reset` |
| Новая миграция | `pnpm db:migrate <name>` |
| Регенерация TS-типов из локальной БД | `pnpm regen:types` ([scripts/regen-types.sh](scripts/regen-types.sh)) |
| Запуск одного теста | `node --test --experimental-strip-types src/path/to/file.test.mts` |
| Все тесты | `node --test --experimental-strip-types "src/**/*.test.mts"` |

`.env.local` копируется из [`.env.local.example`](.env.local.example): `NEXT_PUBLIC_SUPABASE_URL`/`ANON_KEY` берутся из `pnpm db:status`, серверные ключи (DaData, DeepSeek, SiliconFlow, SMTP) — по необходимости.

**CI** ([.github/workflows/ci.yml](.github/workflows/ci.yml)) гоняет `tsc --noEmit` + `pnpm lint`, скрипт-тесты инвариантов (`scripts/test-*.mjs|py`: зарплата, сверка дня, касса, поставки, гости, списания) и `node --test` для `src/lib/stock` и `src/lib/inventory`. Это и есть набор обязательных проверок перед push'ем — `next build` намеренно **не** проверяет типы и lint ([`next.config.ts`](next.config.ts) объясняет почему: Coolify OOM-ит на tsc). Остальные `*.test.mts` в CI не входят — гоняй их сам, если трогал соседний код.

Карта всей документации — [`docs/README.md`](docs/README.md).

## Архитектура

### Route groups (`src/app/`)
- `(auth)/` — публичные страницы login/register/forgot-password/verify-email/set-password (свой layout).
- `(onboarding)/onboarding/` — флоу первого входа (создание аккаунта, инвайты), `actions.ts` рядом.
- `(dashboard)/` — основное приложение под аутентификацией. Модули: `dashboard/` (главная), `people/` (staff, candidates, payroll, roles, departments, automations), `schedule/`, `sales/` (shifts, statistics, additional), `org/` (account, legal-entities, venues, stores, audit), `finance/` (accounts, transactions, inbox, recurring, rules, categories, counterparties), `catalog/` (ингредиенты, блюда, полуфабрикаты), `documents/` (акты инвентаризации, приходные накладные, списания; экшены актов — в `inventory/`), `crm/` (гости), `knowledge/`, `notifications/`, `settings/`, `profile/`. Служебные: `dev/` (impersonate, table-lab), `payroll-preview/`. Меню — [`src/components/shared/nav-sections.ts`](src/components/shared/nav-sections.ts). Server actions модуля — в его `actions.ts` (или в `actions.ts` подраздела). Исключения: у `knowledge/` файла `actions.ts` нет — действия лежат в `src/lib/knowledge/*.ts` (файлы с `"use server"`: `pages.ts`, `required-reading.ts`, `reading-actions.ts`, `mentions.ts` и др.); у `inventory/` экшены разложены по доменам в `inventory/_actions/<домен>.ts` (`sync`, `assignment`, `documents`, `results`, `exclusions`, `resort`, `recount`, `draft`, `catalog`), общие хелперы — в `inventory/actions-shared.ts`. Импортировать нужный домен напрямую; barrel-реэкспорта намеренно нет, чтобы не тянуть весь модуль в клиентский граф.
- `api/` — только то, что не укладывается в server actions: `cron/*` (фоновые задачи по расписанию: `sales-shifts` — общий обработчик Quick Resto с полосами, см. [`docs/sales-shifts.md`](docs/sales-shifts.md); зарплата, выплаты, повторяющиеся платежи, кандидаты, уведомления, web push), `webhooks/tilda` (анкеты кандидатов), `media` (приватные картинки с кэшем), `dadata/{address,party}` (прокси к DaData), `finance/transactions`, `schedule/image`, `people/candidate-photos`, `icons`. Cron-маршруты дёргают воркеры из `scripts/` (`sales-worker.mjs`, `payroll-worker.mjs`, `candidates-worker.mjs`, `crm-*.sh`).
- [`src/middleware.ts`](src/middleware.ts) — обновление сессии Supabase на каждом запросе через `updateSession` из [`src/lib/supabase/middleware.ts`](src/lib/supabase/middleware.ts). Исключены `/api`, статика, `*.html` (GoTrue читает HTML-шаблоны писем из `/public/email-templates/`).

### Парадигма данных
- **Server Actions — основной способ мутаций.** Лимит тела действия поднят до 50 MB ради KB-аплоадов ([`next.config.ts`](next.config.ts:32)) и должен совпадать с `storage.file_size_limit` в [`supabase/config.toml`](supabase/config.toml).
- **Server action не бросает исключение с текстом для пользователя.** В прод-сборке Next.js заменяет текст брошенного из действия исключения английской заглушкой «An error occurred in the Server Components render…», и пользователь не видит причину. Действие, вызываемое из браузера, оборачивается в `actionResult(fn, "<русский fallback>")` из [`src/lib/actions/result.ts`](src/lib/actions/result.ts), клиент разворачивает результат через `unwrapAction`; действия с ответом вида `{ error }` пропускают текст через `errorText` ([`src/lib/actions/error-text.ts`](src/lib/actions/error-text.ts)). Оба фильтра показывают русский текст (наш или `raise exception` из базы) как есть, а английский технический заменяют на fallback — поэтому тексты `raise exception` в миграциях пишем по-русски. `redirect()`/`notFound()` внутри `actionResult` не вызывать: обёртка поймает их как ошибку. Прецедент — удаление штрафа в зарплате, PR #710.
- **Запись адреса во время server action или перехода теряет их результат.** В Next 15 запись адреса через `history.replaceState` / `history.pushState` (RESTORE), переход `router.replace` / `router.push` (NAVIGATE) и «Назад»/«Вперёд» в браузере (popstate, тоже RESTORE) помечают выполняющееся действие отброшенным. Обещание действия при этом завершается, результат приходит. Но обновлённое дерево страницы из ответа (`revalidatePath`) не применяется, а refresh, который запускает Next, уходит сразу, ещё до записи в базу. Итог: «сохранилось, а на экране старое», ошибки нет. Незавершённый `router.refresh()` RESTORE тоже отбрасывает без повтора (по коду Next 15.5). Отсюда правила для экрана, который может писать адрес (вкладка, фильтр, месяц, `?create=` / `?id=`), пока идёт действие:
  - полагаться только на `revalidatePath` нельзя: после `await` экран обновляет данные сам;
  - надёжный способ — перечитать данные **серверным действием** и положить в состояние (так сделаны график и зарплата). Чтение браузерным клиентом в состояние, которое зеркалит props, ненадёжно: его может перезаписать запоздалый автоматический refresh со старыми данными;
  - `router.refresh()` после действия годится, только если экран пишет адрес через `router.replace` / `router.push` или запись адреса не может совпасть по времени с refresh (например, `?create=` чистится один раз при открытии страницы). При записи через `history.replaceState` / `pushState` следующая запись отбросит этот refresh, и повтора не будет;
  - если обновить данные после действия не получается, адрес откладывают, пока действие не закончится: очередь записи адреса «Зала» (`createUrlQueue`).
  Обратное тоже верно: запись адреса через `history.*` во время перехода отменяет сам переход. Поэтому программные переходы из общих элементов оболочки (сайдбар, палитра, колокольчик, переключатели заведения и юрлица, поиск по базе знаний) идут через `useAppRouter` из [`src/hooks/use-app-router.ts`](src/hooks/use-app-router.ts): он объявляет переход событием `app:navigate`, и экраны с отложенной записью адреса её сбрасывают. Голый `useRouter().push/replace` в них не использовать. Механизм — PR #813, подробности — [`src/lib/hall/action-gate.ts`](src/lib/hall/action-gate.ts).
- **Публичного API нет и пока не делаем** — см. ниже раздел политики.

### Supabase-клиенты
- [`src/lib/supabase/server.ts`](src/lib/supabase/server.ts) — SSR-клиент + **per-request кэш** через `React.cache`: `getCachedUser`, `getCachedActiveAccountId`, `getCachedPermissions`. Используй их в RSC, чтобы не дёргать auth/RPC из каждого слоя дерева.
- [`src/lib/supabase/client.ts`](src/lib/supabase/client.ts) — браузерный клиент.
- [`src/lib/supabase/admin.ts`](src/lib/supabase/admin.ts) — service-role (только сервер).
- [`src/lib/supabase/middleware.ts`](src/lib/supabase/middleware.ts) — refresh-сессии для middleware.
- **PostgREST отдаёт не больше 1000 строк** (`max_rows`) и молча обрезает остальное. Справочники, которые могут перерасти тысячу (номенклатура, строки актов), читать через `fetchAllRows` из [`src/lib/supabase/fetch-all.ts`](src/lib/supabase/fetch-all.ts); длинные списки id в `.in(...)` резать `chunk` — они уходят в URL запроса. Прецедент: каталог ингредиентов терял всё после тысячной позиции по алфавиту.
- **Синк Quick Resto (номенклатура, склады, открытые акты) идёт сам** раз в три часа через `/api/cron/sales-shifts` (`runQuickRestoInventorySync` в `src/lib/inventory/quickresto-sync.ts`, кнопка «Синхронизировать» идёт через него же; номенклатура — `nomenclature-sync.ts`). У запуска по расписанию нет пользователя: события и журнал пишутся с `userId: null`. Сверка пишет только новое и изменённое, поэтому `ingredients.synced_at` не годится как «время последней синхронизации» — брать `getNomenclatureSyncState` (`integration_connections.nomenclature_synced_at`, миграция 381). Архивацию вида при пустом ответе или пропаже больше половины позиций сверка пропускает с предупреждением (`planArchive`).
- **Картинки в интерфейсе — с кэшем браузера на месяц.** Приватные (каталог, акты, кандидаты, гости, задачи, база знаний) — постоянным адресом `mediaUrl()` из [`src/lib/storage/media.ts`](src/lib/storage/media.ts) (маршрут `/api/media`), а не подписанной ссылкой: подпись меняется на каждый заход, и браузер качает фото заново. Фото людей из публичного бакета — через `avatarThumbUrl` / `avatarImageUrl` ([`src/lib/people/avatar-thumb.ts`](src/lib/people/avatar-thumb.ts)), оптимизатор держит копию 30 дней. Документы, аудио и видео — по-прежнему подписанной ссылкой.
- Типы БД: [`src/types/database.ts`](src/types/database.ts) (плюс доменные `finance.ts`, `knowledge.ts`). Регенерируется через `pnpm regen:types` — скрипт прогоняет `supabase gen types --local` и дописывает hand-added блок (`WorkingHours`, enum-алиасы). Полный regen иногда заваливает существующий код более строгими null-типами на чужих файлах (`src/lib/knowledge/pages.ts`, `src/lib/supabase/server.ts`); в этом случае либо точечно правьте те места, либо чёрри-пикайте новые блоки руками вместо полной перезаписи.

### Permissions
- Активный account — RPC `get_active_account_id`. Права — RPC `list_my_permissions` (см. миграции `065`, `103`).
- **Пер-аккаунтных перекрытий прав нет**: таблица `account_role_permissions` удалена миграцией `138_owner_only_system_role.sql`. Права роли задаются только через `role_permissions.granted`, и `has_permission` идёт по `user_venue_roles → role_permissions → permissions` для активного venue — никакой второй таблицы с перекрытиями (прежняя формулировка здесь была устаревшей). С миграции `237` у функции есть быстрый путь: если транзакционный GUC `app.ctx_ready = '1'`, права читаются из `app.perms`, иначе выполняется тот же запрос. Подробности — в memory `permissions_override_semantics.md`. Greenfield-wipe `platform.*` зафиксирован в `permissions_wipe_policy.md` (миграция 034).
- В `src/types/database.ts` тип `account_role_permissions` ещё лежит — артефакт давнего regen, живого кода за ним нет; уедет при следующей полной регенерации типов.
- **Рабочая станция** (миграции `451`, `452`; справка — [`docs/handbook/org/workstations.md`](docs/handbook/org/workstations.md), дизайн — `docs/superpowers/specs/2026-11-30-workstation-v2-design.md`, v1 `2026-11-28-workstation-design.md` заменён частично). Доступ к станции — право `workstation.access` («Доступ к рабочей станции» в блоке «Рабочая станция» вкладки «Права доступа»). Набор станции — фиксированный список прав с `permissions.station_only` (брони, «Зал», гости, `crm.view_loyalty`): в сессии станции действует только он, и только у того, у кого есть доступ (его должность или опубликованная смена сегодня в такой должности); `is_account_owner` на станции `false`, права владельца там не действуют, и допуски мимо `has_permission` (`candidate_venue_permission`, `inventory_deduction_user_can_post`, `cash_control_notification_visible`) там отвечают «нет»; новые такие проверки (владелец по `owner_id` или `role_permissions` напрямую) должны делать то же. Сессия, чей `session_id` есть в `private.workstation_sessions`, обычной не бывает никогда: закрытый вход, вход прошлого рабочего дня, отозванной или заблокированной станции, архивного заведения — без прав вообще (`ws_context` отдаёт станцию без `business_date`), `workstation_context` для него `null`, и экран станции его закрывает. В обычной сессии `station_only` ничего не меняет: право действует, если выдано должности. Правило живёт в базе: `has_permission`, `list_my_permissions`, `has_venue_permission`, `get_active_venue_id`/`get_active_account_id` и кэш `pgrst_pre_request` (237) считают его одинаково. Вход на станции — сессия GoTrue, `session_id` из JWT которой лежит в `private.workstation_sessions`; вход по ПИНу кассы из 4 цифр (5 неудач за 15 минут закрывают ввод на 5). Подключение — одноразовым кодом из 6 цифр (15 минут, в базе хэш): управляющий жмёт «Добавить станцию» в карточке заведения (`workstation_create`), код вводят на `/workstation` (`workstation_activate`, сервер-only; 5 промахов с адреса за 10 минут блокируют адрес, 300 по системе гасят все коды), «Новый код» (`workstation_new_code`) заменяет ключ станции. Станция привязана к ключу в cookie (`ws_key`, `src/lib/workstation/`). Логика маршрутов: [`src/middleware.ts`](src/middleware.ts) через `updateSession` отправляет браузер с ключом на `/workstation`; `(dashboard)/layout.tsx` решает, станция это или обычный вход (RPC `workstation_context` на каждый рендер layout у всех — иначе не поймать вход станции, унесённый в браузер без ключа; частые пути — уведомления, палитра — зовут его только при cookie `ws_key`). На станции нет верхней полосы: кто вошёл и «Завершить работу» — в подвале бокового меню (`station-person.tsx`), станция и заведение — в его шапке. Журнал и уведомления: `org.workstation.{created,code_issued,activated,codes_reset,revoked,blocked,login,logout,pin_locked,ip_changed}`, фразы в `src/lib/audit/workstations-text.ts`, тест сверяет их с вызовами `ws_audit`/`ws_notify`/`ws_notify_venue` в 452. Известные ограничения: layout сверяет только `stationId` из `ws_key`, не его секрет; страницы, которые читают `profiles.active_venue_id` напрямую (настройки интеграций, карточки кандидатов), в сессии станции могут показывать заведение, выбранное на телефоне, а не заведение станции. Прод: `451` применять `psql -1 -U supabase_admin -v ON_ERROR_STOP=1` — она сама падает, если на таблицах есть незнакомые политики с `owner_id` (откат целиком); владельцу функций перед `452` нужны DELETE на `auth.sessions` и SELECT на `auth.refresh_tokens` и `auth.users` — миграция проверяет это сама и иначе падает (применять под `supabase_admin`). Порядок выкатки — раздел «Порядок выкатки» в `docs/superpowers/plans/2026-11-30-workstation-v2.md`. Правило станции добавляет к `has_permission` поиск сессии по JWT: после выкатки сверить `pg_stat_statements` по `has_permission`/`ws_context`; включённый кэш 237 (`PGRST_DB_PRE_REQUEST`) считает его один раз на запрос.

### График работы: видеть ≠ планировать
- Опубликованный график всей команды видит любой активный сотрудник заведения — через SECURITY DEFINER RPC `schedule_team_shifts(from, to)` (миграция 358), который отдаёт только поля для сетки. Политика `schedule_shifts_read` по-прежнему отдаёт сотруднику только свои смены.
- `schedule.view_all` — это **планирование** (черновики, ставки, стажировки кандидатов, вся история), а не «просто видеть». Новые данные для сотрудников без него — только через такие узкие RPC, не расширением RLS.
- Замены смен — таблица `schedule_shift_swaps` и `schedule_swap_command` (358): решает управляющий с `schedule.shift_assign`, ответ коллеги необязателен.

### Tenancy
Трёхуровневая модель **Account → LegalEntity → Venue**. Действующая модель описана в [`docs/CURRENT_TENANCY.md`](docs/CURRENT_TENANCY.md); [`docs/MERGE_PLAN.md`](docs/MERGE_PLAN.md) — исторический план слияния finance-tracker (на его параграфы ссылаются миграции 032–045). Старые URL (`/staff`, `/settings/roles`, `/settings/venues`, `/settings/account`, `/settings/profile`) — **301-redirect**ы в [`next.config.ts`](next.config.ts) на новые `/people/*`, `/org/*`, `/profile`.

### Supabase: миграции и тесты
- `supabase/migrations/` — линейная нумерация `NNN_*.sql`. Номер последней смотреть в `ls supabase/migrations | tail -1` (и в `origin/main` перед выбором номера), а не в документации. Не переставлять и не редактировать применённые миграции.
- **Миграция, которая пересоздаёт функцию (`create or replace`), берёт её тело из последней версии — в main *и* в открытых PR.** Иначе две ветки молча затирают поля друг друга: так 437 (`closedReason`) и пропуск на парковку (`needsPass`) по очереди переписывали `public.crm_hall_day`, и на общем локальном стенде то одно, то другое «пропадало». Перед правкой: `git grep -l "function public.<имя>" origin/main -- supabase/migrations` и то же по веткам открытых PR; если функцию трогает другой PR — договориться, кто чья база, и перенумеровать вторую миграцию на её тело.
- **Создание новой**: `pnpm db:migrate <name>` запускает `supabase migration new`, который кладёт файл в формате `<timestamp>_<name>.sql`. Сразу **переименовать** в следующий по порядку `NNN_<name>.sql` (например `132_<name>.sql`), чтобы сохранить convention. Линейная нумерация — не косметика: она нужна, чтобы reviewer мог проверить «не разъехалась ли последовательность» и для self-hosted apply-флоу.
- `supabase/seed.sql` — тестовые данные для локальной разработки (применяется автоматически при `pnpm db:reset`).
- `supabase/tests/` — SQL-тесты по модулям (зарплата, продажи, график, склад, финансы и др.); в CI не запускаются, гонять локально против `pnpm db:reset`.
- **Локальный Postgres падает от отказа в праве на функцию.** В образе `supabase/postgres:17.6.1.106` (Supabase CLI 2.98.2, `supautils` 3.2.0) вызов функции без права EXECUTE под `anon`/`authenticated`/`service_role` из psql-сессии `postgres` даёт segfault и перезапуск всей базы. Через PostgREST (сессия `authenticator`) и на проде (15.8.1.085, `supautils` 2.9.1) — обычный «permission denied»; в 17.6.1.136 (`supautils` 3.2.2) исправлено. В SQL-тестах права проверять через `has_function_privilege`, отозванную функцию под `set local role` не вызывать.
- Прод — **self-hosted**, миграции катятся через SSH (см. memory `self_hosted_supabase.md`). Деплой приложения в Coolify **ручной**: мерж в `main` прод не выкатывает. Runbook'и — [`docs/ops-backups.md`](docs/ops-backups.md), [`docs/supabase-upgrade-runbook.md`](docs/supabase-upgrade-runbook.md).

#### Конвенции при написании миграций (закрывают повторяющиеся advisor-баги)

- **`SET search_path = public, pg_catalog` обязателен в теле каждой `create or replace function` в `public`** (триггеры, RPC, helpers). PostgreSQL при OR REPLACE сбрасывает все attributes, не перечисленные в новом определении, — поэтому ALTER FUNCTION ... SET search_path из более ранней миграции (например `160_security_advisor_cleanup.sql`) обнуляется, когда функцию редактируют. Если функция работает с расширением `vector`, добавлять `extensions`: `set search_path = public, extensions, pg_catalog`. Прецедент: 166 и 172 пересоздали 4 trigger-функции без SET — пришлось делать fixup-миграцию 174.
- **`auth.uid()` в RLS оборачивай в `(select auth.uid())` сразу при создании политики**, чтобы Postgres хоистил вызов в InitPlan (закрывает advisor `auth_rls_initplan`). То же для `current_setting(...)`, `auth.jwt()`, `auth.role()`.
- **Если миграция массово переписывает текст RLS-политик через `replace()` на `pg_policies.qual`/`with_check`, она должна обрабатывать обе формы**: `auth.uid()` (как хранится локально в supabase CLI) **и** голый `uid()` (как хранится на проде, потому что `auth` был в search_path сессии при создании политики). Идемпотентный паттерн — placeholder-pipeline: unwrap всех known wrapped-форм → `<<MARKER>>` → re-wrap финальной формой. Пример — миграция 163. Прецедент: 161 локально работала, на проде была no-op.
- **Permissive RLS policies на одну `(role, action)` пару — single, не двойная.** Дублирование (например `*_select` + `*_write FOR ALL`) триггерит advisor `multiple_permissive_policies` и double-overhead на каждую строку. Если две независимые policy на одно действие — OR-объединить в одну. Если `FOR ALL` пересекается с отдельной `*_select` — разделить `FOR ALL` на `FOR INSERT/UPDATE/DELETE` (без SELECT) и расширить `*_select USING` до `(view OR manage)`, чтобы manage-юзеры без view не потеряли SELECT (роль вполне может иметь manage без view — права задаются по каждому коду отдельно).
- **`create index` для FK — без `CONCURRENTLY`** в миграциях. Supabase CLI прогоняет миграции в одной транзакции, а CONCURRENTLY требует вне-транзакционного контекста. На наших размерах таблиц AccessExclusiveLock — миллисекунды; для будущих big-таблиц рассмотреть отдельный workflow.
- **SECURITY DEFINER-функция только для сервера (cron, воркеры) — отзывать execute явно у `anon, authenticated`**, не только `from public`. Supabase выдаёт этим ролям явные права по умолчанию, и `revoke all … from public` их не снимает: функция остаётся вызываемой через `/rest/v1/rpc` с публичным ключом. Прецедент: `claim_birthday_*` из 140 отдавали даты рождения всех аккаунтов анониму — закрыто в 361.
- **Миграция с GRANT/REVOKE проверяет результат** (`has_function_privilege` / `has_column_privilege` → `raise exception`). От роли, которая не владеет объектом, REVOKE/GRANT выдают только WARNING и молча ничего не меняют. Образцы — 360, 361.
- **Подзапрос к `venues` в политике `user_venue_roles` (и наоборот) даёт бесконечную рекурсию RLS** — аккаунт заведения брать через SECURITY DEFINER `public.venue_account_id(venue_id)` (как в 361).
- **`profiles`: чтение — по списку колонок.** С миграции `360` у `anon`/`authenticated` нет SELECT на таблицу целиком — только на колонки, кроме `phone`, `telegram_id`, `birth_date`, `address` (контакты коллег иначе открывались вместе со строкой через `profiles_select`). Новая колонка `profiles` читаема пользователем только после `grant select (<колонка>) on public.profiles to anon, authenticated` в той же миграции; `select("*")` по `profiles` из пользовательского клиента падает с permission denied. Свои контакты сервер читает admin-клиентом по `user.id`, чужие — через `get_venue_staff` или карточку сотрудника за `people.view_staff_details`.
- **Журнал событий (`audit_logs`) пишется только сервером.** Из SQL — `public.log_audit()` внутри триггера или функции (прямой вызов от `anon`/`authenticated` через rpc/graphql с миграции `362` отклоняется) или прямой `insert` в SECURITY DEFINER-функции. Из server actions — `writeAuditEvent` (`src/lib/audit/write.ts`); `supabase.rpc("log_audit")` из приложения не вызывать. Код события — `<раздел>.<объект>.<глагол>`: префикс задаёт раздел журнала (`src/lib/audit/modules.ts`), суффикс — категорию действия (`action-categories.ts`); новому коду нужна фраза в `src/lib/audit/format.tsx` или соседнем файле, иначе в ленте будет общая подпись. Массовые операции и фоновые воркеры пишут одну строку на команду, не на каждую строку данных. `writeAuditEvent` пишет service-role клиентом, поэтому перед ним убедись, что запись данных правда прошла: `update`/`delete` пользовательским клиентом под RLS не дают ошибку, а молча меняют 0 строк — добавляй `.select("id")` и отказывай при пустом результате (прецедент — группы статей и контрагентов, PR #694: без этого журнал фиксировал правки, которых не было). Читать журнал можно с `org.view_audit`; журнал одной сущности без этого права (кандидат — 354, акт инвентаризации — 366) открывается отдельной OR-веткой в той же политике `audit_logs_select` с `entity_id is not null`, префиксом кода и проверкой, что сама сущность видна пользователю (`exists` по её таблице), — иначе право одного заведения открывает журналы всех.
- **Композитный FK требует композитного индекса.** Если FK = `(account_id, X)` на `(account_id, id)` родителя, single-column `(X)` index НЕ покрывает FK lookup для cascade delete. Создавай `(account_id, X)` именно в том порядке.

### «Резервы» (`/crm/hall`) — договорённости
- В пользовательских текстах экрана — **«резерв»**, не «бронь» («Новый резерв», «Отменить резерв», «резерв на 23:37»). Тексты `raise exception` в 432 ещё говорят «бронь» — менять при следующей правке этих функций.
- Карточки столов — **одной высоты** и без кнопок при наведении: свободный стол — нажатием (окно посадки), действия — правой кнопкой и «⋯» (`action-menu.tsx`, один набор действий для карточки, «Списка» и таймлайна; шаг мини-карточки — через `selectReservation(id, intent)`).
- Подсветка стола после действия — общая: `hall.flashTable(id, "brand" | "success")`, ставится откуда угодно (карточка, меню, мини-карточка).
- Выбор залов, «столов в ряд» и вид карточки — cookie (`src/lib/hall/view-prefs.ts`), сервер рисует сразу нужный вид.
- Соседние дни подгружаются заранее (`use-hall-day.ts`, кэш на 2 минуты): показ сразу из кэша, свежая копия следом — кэш поэтому не сбрасывается событиями канала.

### Правая кнопка мыши
Системное меню браузера выключено во всём приложении (`NativeContextMenuGuard` в dashboard-layout), кроме ссылок, полей ввода, картинок и выделенного текста. Своё меню по правой кнопке обязано вызвать `preventDefault()` в `onContextMenu` (как `usePointerMenu` в «Резервах»).

### Дизайн-система — источник истины
Первая остановка для любой UI-работы — [`docs/design-system.md`](docs/design-system.md): правила ведутся там, текстом. Подтверждения — только `ConfirmDialog` (или `useConfirm()` из обработчика) из `src/components/shared/confirm-dialog.tsx` с тоном по смыслу действия; `AlertDialog` удалён, `window.confirm` и голый `Dialog` с двумя кнопками не используем (раздел «Modal»). `sheerly.pen` (node `Q4FzoZ`) — архив исходных макетов, он не обновляется и при расхождении не действует. Токены/размеры/отступы/скругления не выдумывать. См. memory `feedback_design_system_first.md`.

### Мобильная версия — грабли и решения
Перед правкой мобильной вёрстки (тулбары, таблицы, сайдбар, инпуты, overflow) — [`docs/mobile-web.md`](docs/mobile-web.md). Там уже пойманные баги iOS Safari (горизонтальное переполнение, зум при фокусе на input), флекс-трапы (`min-w-0`), поведение shadcn-сайдбара в мобильном `Sheet` и адаптивные конвенции. Легко повторить заново, если не знать про них.

### Тесты
`node:test`, `.test.mts`, без отдельного раннера. Примеры — `src/lib/knowledge/collection-*.test.mts`, `src/lib/run-with-concurrency.test.mts`. Запуск одиночного — `node --test --experimental-strip-types <file>`.

### Игнорируемые папки
[`_legacy_from_crm2/`](_legacy_from_crm2) и [`_legacy_from_finance/`](_legacy_from_finance) — архив до слияния, исключены из `tsconfig.json` и ESLint. Не править, не импортировать.

### Конвенции для новых сущностей
При добавлении новой top-level таблицы или сущности — **обязательно** пройти по чек-листам в [`docs/CONVENTIONS.md`](docs/CONVENTIONS.md):
- **Тенантность**: `account_id` + композитный `UNIQUE (account_id, id)` + композитные FK от детей. Прецеденты боли от пропуска — finance Stage 4, inventory Stages 1-4.
- **Жизненный цикл удаления**: `archived_at` + `archived_by` + RLS-сплит live/archive + триплет server actions (`archive`/`restore`/`delete`) + переиспользуемые dialog'и + архив-страница. Прецедент-эталон — venues (миграция 198, PR соответствующий).

## Политика репозитория

### Handbook — обязательное обновление при user-visible PR

В репо есть `docs/handbook/` — пользовательская справка по приложению (обучалка по модулям). Это не dev-документация и не внутренняя `/knowledge` фича пользователя; см. [`docs/handbook/README.md`](docs/handbook/README.md).

**Правило**: каждый PR, который меняет что-то видимое пользователю (новая фича, изменение существующего UI/UX, новые ограничения, новые ошибки), обязан **обновить или создать** соответствующую страницу в `docs/handbook/<module>/`.

- Если фича попадает в существующий модуль (папки `docs/handbook/<module>/`, оглавление в порядке меню — в [`README.md`](docs/handbook/README.md)) — дополни `index.md` или заведи отдельную страницу: `<module>/<feature>.md`. Справка встроена и в само приложение (кнопки «?», например `schedule-help.tsx`) — при изменении поведения правь оба места.
- Новый модуль — заведи новую папку из [`_template.md`](docs/handbook/_template.md) и добавь ссылку в [`README.md`](docs/handbook/README.md).
- Если на момент PR пользовательский сценарий ещё не финален — допустимо оставить секции с `_TBD_`, но сама страница (или хотя бы пункт в ней) должна появиться. Это сигнал, что фича существует.
- Пиши с точки зрения пользователя, а не разработчика. Никаких упоминаний server actions, RPC, имён колонок БД.

Пока handbook **не публикуется пользователям** — это markdown в репо как источник правды. План публикации (роут `/help`, MDX) — в `BACKLOG.md`.

### Публичный API — отложен

Публичного API (внешний доступ по ключу/токену) сейчас нет и сознательно не делаем. Каждый внешний контракт = жёсткое ограничение, стабилизировать его до устаканивания ядра дорого. См. соответствующий пункт в `BACKLOG.md` — там зафиксированы триггеры, при которых возвращаемся к теме.

Если по ходу работы появляется внешний потребитель (интеграция, мобильное приложение, партнёр) — это сигнал, что пора планировать публичный API; флагни этот факт явно вместо того, чтобы тихо добавлять «временный» endpoint.

### Граница: handbook vs `/knowledge` фича

`docs/handbook/` — справка про приложение (для всех пользователей, поставляется с релизом).
`src/app/(dashboard)/knowledge/` — фича, где конкретный пользователь ведёт **свою** базу знаний в **своём** аккаунте (контент в Supabase). Это разные сущности, не сливать.
