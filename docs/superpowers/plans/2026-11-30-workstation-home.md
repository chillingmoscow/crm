# Главная рабочей станции — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** после входа по ПИНу на станции открывается «Главная» — панель смены из пяти блоков, настраиваемых на заведение; в меню станции появляются «График», «Задачи» (с приёмкой) и «База знаний».

**Architecture:** одна миграция `463` (план писался под 462; номер занял main — переименована) расширяет набор станции, заводит настройку блоков и узкие SECURITY DEFINER RPC для блоков (заведение и рабочий день берутся из `private.ws_context()`, а не из аргументов). Страница `/station` в `(dashboard)` рисует включённые блоки; каждый блок — серверная загрузка + клиентская карточка с `useAutoRefresh` раз в минуту. Меню станции — свой список `STATION_NAV`, а не фильтр общего меню.

**Tech Stack:** Next.js 15 (App Router, server actions), Supabase Postgres (RLS, SECURITY DEFINER), shadcn/ui, `@dnd-kit/sortable`, `node:test`.

**Spec:** [docs/superpowers/specs/2026-11-30-workstation-home-design.md](../specs/2026-11-30-workstation-home-design.md)

## Global Constraints

- Все тексты интерфейса и `raise exception` — по-русски; в текстах «резерв», не «бронь».
- Действия, вызываемые из браузера, — `actionResult(fn, "<русский fallback>")`, на клиенте `unwrapAction`; `redirect()` внутри `actionResult` не вызывать.
- UI — по `docs/design-system.md`: токены и размеры не выдумывать; подтверждения — только `ConfirmDialog`/`useConfirm()`.
- Миграция — номер `462` (перед мержем заново: `git fetch origin && git ls-tree --name-only origin/main supabase/migrations/ | tail -3`; если 462 занят — следующий свободный). Каждая функция — `set search_path = public, pg_catalog`; новые RPC: `revoke all … from public, anon` + `grant execute … to authenticated`; private-функции: `revoke all … from public, anon, authenticated, service_role` и `grant execute … to postgres` для тех, что зовут функции, принадлежащие на проде `postgres` (как в 455). Применённые миграции 455/456 не править.
- Миграция не пересоздаёт чужие функции (`crm_hall_day`, `has_permission`, `schedule_task_command` и т. п.).
- Набор станции после 462 — ровно: 7 кодов `crm.*` из 455 + `schedule.review`, `kb.view_pages`, `kb.comment_pages`, `payroll.hand_out`. `schedule.view_all` в набор не входит. Миграция проверяет состав и падает при расхождении (как блок в конце 455).
- Блоки: коды `metrics`, `shift`, `reservations`, `tasks`, `payouts`; порядок по умолчанию именно такой, все включены. Неизвестные коды в сохранённой настройке отбрасываются, недостающие добавляются в конец включёнными.
- Рабочий день блоков — `business_date` из `private.ws_context()` (граница `sales_settings.day_start_hour` через `private.crm_hall_clock`), не календарная дата.
- Автообновление блока — раз в 60 000 мс, пока вкладка видна (`useAutoRefresh`); ошибка блока не роняет соседей: «Не удалось загрузить» + повтор внутри блока.
- Пустые блоки: «Резервов на сегодня нет», «Задач на сегодня нет», «Выплат сегодня нет», «Сегодня никто не работает».
- Выплаты на станции — только строки наличных (`schedules->schedule->>'method' = 'cash'`) с `pay_date` = рабочий день; «Выдал(а)» — только отметка «отдал(а) на руки» (новые поля `handed_out_at`, `handed_out_by`), деньги, финансы и `state` не трогает; доступна только для строк `issued`/`partial`; строки `planned` — серым «Будет выдано в 14:00».
- Журнал: `org.workstation.home_changed` (через `private.ws_audit`), `payroll.payout_plan.handed_out` и `payroll.payout_plan.hand_out_cancelled` (entity_type `payroll_payout_plan`, entity_id = plan_id, details `{rowId, employeeId, name, amount}`), пишутся внутри SQL-функций.
- Локальная БД общая между сессиями: `pnpm db:reset` не запускать; миграцию применять `psql` к локальному стенду и проверять, что твои функции на месте; стенд открывать на `127.0.0.1`. Чужие dev-серверы (порт 4460) не останавливать.
- Тесты — `node --test --experimental-strip-types <file>`; SQL-тесты — в `supabase/tests/`, права проверять через `has_function_privilege`, отозванную функцию под `set local role` не вызывать.

## Review Focus

1. **Обычный (не станционный) вход зовёт RPC блоков** — `station_home_metrics/shift/payouts`, `station_payout_hand_out` отвечают «Доступно только на рабочей станции»; управляющий вне станции, открывший `/station`, уходит на `/dashboard`. Тест — в Task 1 (SQL) и Task 4 (страница).
2. **Отметка «Выдал(а)» на чужой строке** — строка другого заведения, другого дня, перевод (не наличные) или ещё `planned` → отказ, ничего не меняется и журнал не пишется. Тест — Task 1.
3. **Ночь после полуночи** (00:00 — час начала дня): блоки берут вчерашний рабочий день из `ws_context`, а не календарный. Тест — Task 1 (`station_home_shift` по смене, начавшейся вчера вечером).
4. **Заведение без продаж** (нет `sales_settings` или строки `sales_days`) — блок показателей пустой («Данных о продажах за сегодня пока нет»), не ошибка. Тест — Task 1 + Task 5.
5. **Сохранённая настройка с неизвестным/дублирующимся кодом** — `station_home_set` отказывает при дубле/неизвестном коде; чтение нормализует старые записи. Тест — Task 1 (SQL) и Task 2 (`normalizeHomeBlocks`).

---

### Task 1: Миграция 462 — набор станции, настройка главной, RPC блоков

**Files:**
- Create: `supabase/migrations/462_workstation_home.sql`
- Create: `supabase/tests/workstation-home.sql`
- Modify: `src/types/database.ts` (точечно дописать новые функции/колонки, без полной регенерации)

**Interfaces:**
- Produces (SQL, все `security definer`, `grant execute … to authenticated`):
  - `public.station_home_blocks(p_venue uuid default null) returns jsonb` — массив `[{block text, enabled boolean}]` как сохранён (может быть `[]`). Доступ: сессия станции (заведение = `ws_context().venue`, `p_venue` игнорируется) или `has_venue_permission(p_venue,'org.manage_venues')`; иначе `raise exception 'Нет права управлять рабочими станциями заведения'`.
  - `public.station_home_set(p_venue uuid, p_blocks jsonb) returns jsonb` — сохраняет и возвращает массив. Только вне станции, право `org.manage_venues` в заведении (`private.ws_require_manager`). Каждый `block` ∈ 5 кодов, без повторов, `enabled` boolean — иначе `'Неверный список блоков главного экрана'`. Пишет `private.ws_audit(p_venue, auth.uid(), 'org.workstation.home_changed', null, jsonb_build_object('blocks', p_blocks))`, только если список изменился.
  - `public.station_home_metrics() returns jsonb` — `{businessDate, today: {status, calculated, overrides}|null, lastWeek: {status, calculated, overrides}|null}` из `sales_days` заведения станции за `business_date` и `business_date - 7`.
  - `public.station_home_shift() returns jsonb` — массив `{shiftId, userId, casualId, name, avatarUrl, role, gender, startsAt, endsAt, arrivedAt}` по опубликованным сменам заведения станции, чьё `starts_at` попадает в `private.ws_day_bounds(venue, business_date)`, по `starts_at, name`. `arrivedAt` — минимальный `payroll_attendance.starts_at` по `shift_id` со статусом в `('confirmed','deviation','open','unplanned')`, иначе `null`. Имя/аватар/род — из `profiles` (casual — `payroll_employees.name`), должность — `roles.name` по `role_id` или `payroll_employees.role_name`.
  - `public.station_home_payouts() returns jsonb` — массив `{rowId, planId, employeeId, name, amount, issued, state, handedOutAt, handedOutByName}` по строкам наличных выплат заведения станции с `pay_date = business_date` в планах `state='approved'`, по имени. Требует `has_permission('payroll.hand_out')`.
  - `public.station_payout_hand_out(p_row uuid, p_done boolean) returns jsonb` — ставит (`p_done=true`: `handed_out_at=now()`, `handed_out_by=auth.uid()`) или снимает (`null, null`) отметку, возвращает строку в форме `station_home_payouts`. Отказы: не та строка (заведение/день/не наличные/план не approved) → `'Эта выплата не относится к сегодняшней смене'`; `p_done` и `state='planned'` → `'Эта выплата ещё не выдана'`. Повторная установка уже стоящей отметки — без изменений и без журнала. Журнал — insert в `audit_logs` кодами из Global Constraints.
  - Все четыре функции блоков начинают с `private.ws_home_venue(out venue uuid, out business_date date)`, которая берёт `private.ws_context()` и при `station is null or business_date is null` делает `raise exception 'Доступно только на рабочей станции'`.
- Таблица: `private.workstation_home(venue_id uuid primary key references public.venues(id) on delete cascade, account_id uuid not null, blocks jsonb not null, updated_by uuid, updated_at timestamptz not null default now())`.
- Колонки: `payroll_payout_rows.handed_out_at timestamptz`, `payroll_payout_rows.handed_out_by uuid references auth.users(id)`.
- Права: `insert into public.permissions(code,module,description) values ('payroll.hand_out','workstation','Отмечать выдачу зарплаты на руки') on conflict …`; `update public.permissions set station_only=true where code in ('schedule.review','kb.view_pages','kb.comment_pages','payroll.hand_out')`; в конце — `do $$` с проверкой точного состава 11 кодов.

- [ ] **Step 1: Написать SQL-тест `supabase/tests/workstation-home.sql`** по образцу `supabase/tests/workstation-permissions.sql` (тот же способ поднять сессию станции и обычную сессию в транзакции с `rollback`). Проверки (`raise exception` при провале):
  - набор `station_only` = ровно 11 кодов из Global Constraints;
  - в обычной сессии `station_home_metrics()`, `station_home_shift()`, `station_home_payouts()`, `station_payout_hand_out(…)` падают с `'Доступно только на рабочей станции'`;
  - `station_home_set` в сессии станции падает; у управляющего — сохраняет; с `[{"block":"tasks","enabled":true},{"block":"tasks","enabled":false}]` и с `{"block":"news"}` — `'Неверный список блоков главного экрана'`; сохранение того же списка второй раз не добавляет строку `org.workstation.home_changed`;
  - `station_home_blocks()` в сессии станции отдаёт сохранённое управляющим;
  - в сессии станции с рабочим днём D смена, начавшаяся в D 22:00, видна в `station_home_shift()` при `now()` = D+1 01:00 (рабочий день до `day_start_hour`); смена D−1 не видна;
  - `station_home_metrics()` для заведения без `sales_days` отдаёт `today: null, lastWeek: null`;
  - `station_payout_hand_out` на строку `planned` → `'Эта выплата ещё не выдана'`; на строку другого заведения / другого `pay_date` / графика `transfer` → `'Эта выплата не относится к сегодняшней смене'`; на `issued` — ставит `handed_out_at`, пишет одну строку `payroll.payout_plan.handed_out`; `p_done=false` снимает и пишет `payroll.payout_plan.hand_out_cancelled`; `state`, `issued` и `payroll_payments` не меняются;
  - `has_function_privilege('anon', 'public.station_home_metrics()', 'execute')` = false.

- [ ] **Step 2: Прогнать тест — падает** (функций нет).
Run: `psql "$(supabase status -o env | grep DB_URL | cut -d= -f2- | tr -d '"')" -v ON_ERROR_STOP=1 -f supabase/tests/workstation-home.sql`
Expected: ERROR про отсутствующую функцию/колонку.

- [ ] **Step 3: Написать `462_workstation_home.sql`** по интерфейсам выше. Тело `station_home_shift` строить по `schedule_team_shifts` (358) и `get_venue_staff`; метод графика выплат — `payroll_payout_settings.schedules -> plan.schedule ->> 'method'`.

- [ ] **Step 4: Применить к локальному стенду и прогнать тест.**
Run: тот же `psql … -1 -f supabase/migrations/462_workstation_home.sql`, затем тест из Step 2.
Expected: без ошибок. Перед применением убедиться, что номер 462 не занят чужой миграцией на общем стенде (`select version from supabase_migrations.schema_migrations order by 1 desc limit 3`).

- [ ] **Step 5: Дописать типы в `src/types/database.ts`** (новые функции в `Functions`, колонки `payroll_payout_rows`), `pnpm exec tsc --noEmit` — без ошибок.

- [ ] **Step 6: Commit** — `Рабочая станция: миграция главной (набор станции, настройка блоков, данные блоков)`.

### Task 2: Блоки и разделы станции — чистые модули

**Files:**
- Create: `src/lib/workstation/home-blocks.ts`, `src/lib/workstation/home-blocks.test.mts`
- Modify: `src/lib/workstation/station-paths.ts`, `src/lib/workstation/station-paths.test.mts`
- Create: `src/lib/workstation/station-nav.ts`

**Interfaces:**
- Produces:
  - `export const HOME_BLOCKS = ["metrics","shift","reservations","tasks","payouts"] as const; export type HomeBlock = typeof HOME_BLOCKS[number];`
  - `export const HOME_BLOCK_META: Record<HomeBlock, { title: string; description: string }>` — названия: «Показатели дня», «Смена сейчас», «Резервы сегодня», «Задачи на сегодня», «Выплаты сегодня»; описания — одной строкой из макета `docs/superpowers/specs/assets/2026-11-30-workstation-home.html`.
  - `export type HomeBlockSetting = { block: HomeBlock; enabled: boolean };`
  - `export function normalizeHomeBlocks(saved: unknown): HomeBlockSetting[]` — всегда 5 элементов.
  - `export function enabledHomeBlocks(saved: unknown): HomeBlock[]`.
  - `station-paths.ts`: `STATION_HOME = "/station"`; разделы — `{ path: string; exact?: boolean }[]`: `/station`, `/crm/hall`, `/crm/guests`, `/schedule` (exact), `/knowledge`. `isStationPath` — та же сигнатура.
  - `station-nav.ts`: `export type StationNavItem = { title: string; href: string; icon: LucideIcon; permission?: string }; export const STATION_NAV: { title: string; items: StationNavItem[] }[]` — «Зал»: Главная `/station`, Резервы `/crm/hall` (`crm.view_reservations`), Гости `/crm/guests` (`crm.view_guests`); «Смена»: График `/schedule`, Задачи `/schedule?view=tasks` (`schedule.review`), База знаний `/knowledge` (`kb.view_pages`). Иконки — те же, что у этих разделов в `nav-sections.ts`; Главная — как у «Главной» приложения.

- [ ] **Step 1: Тесты.** `home-blocks.test.mts`:
  - `normalizeHomeBlocks(null)` → 5 блоков в порядке `HOME_BLOCKS`, все `enabled: true`;
  - `normalizeHomeBlocks([{block:"tasks",enabled:false},{block:"news",enabled:true},{block:"metrics",enabled:true},{block:"tasks",enabled:true}])` → `[tasks:false, metrics:true, shift:true, reservations:true, payouts:true]` (неизвестный и дубль отброшены, недостающие — в конец включёнными);
  - `enabledHomeBlocks([{block:"payouts",enabled:false}])` → `["metrics","shift","reservations","tasks"]`.
  `station-paths.test.mts`: обновить ожидания; `isStationPath("/station")`, `"/schedule"`, `"/schedule?view=tasks"`, `"/knowledge/abc"` → true; `"/schedule/templates"`, `"/schedule/attendance"`, `"/crm"`, `"/dashboard"` → false; `STATION_HOME === "/station"`.
- [ ] **Step 2: Прогнать — падают.** Run: `node --test --experimental-strip-types src/lib/workstation/home-blocks.test.mts src/lib/workstation/station-paths.test.mts`
- [ ] **Step 3: Реализовать модули.** Обновить комментарий-шапку `station-paths.ts` (какие разделы и почему `/schedule` — только точно).
- [ ] **Step 4: Прогнать — проходят.**
- [ ] **Step 5: Commit** — `Рабочая станция: список блоков главной и разделы станции`.

### Task 3: Вход на «Главную» и меню станции

**Files:**
- Modify: `src/app/workstation/_components/pin-screen.tsx` (константа `HALL` → `STATION_HOME`), `src/app/workstation/page.tsx:82` (`redirect(STATION_HOME)`)
- Modify: `src/components/shared/sidebar.tsx` (в режиме станции рисовать `STATION_NAV`, фильтруя по правам из текущего набора), `src/components/shared/command-palette.tsx` (в режиме станции — пункты `STATION_NAV`)
- Modify: `src/app/(dashboard)/people/roles/[roleId]/_components/permission-modules.ts` (группа `WORKSTATION`: описание «На компьютере заведения: главная смены, резервы, гости, график, задачи и база знаний»; уровень `full` добавляет `["workstation.access","payroll.hand_out"]`)

**Interfaces:**
- Consumes: `STATION_HOME`, `isStationPath`, `STATION_NAV` (Task 2).

- [ ] **Step 1:** Найти все места с `"/crm/hall"` как целью станции: `grep -rn '"/crm/hall"' src/app/workstation src/lib/workstation src/lib/supabase/middleware.ts` — заменить на `STATION_HOME` там, где это посадка станции (не ссылки на «Резервы»).
- [ ] **Step 2:** Сайдбар и палитра станции по `STATION_NAV`; заголовки групп «Зал»/«Смена» — стилем существующих секций сайдбара. Активный пункт «Задачи» — при `pathname === "/schedule"` и `view=tasks`, «График» — при `/schedule` без `view=tasks`.
- [ ] **Step 3:** Проверить на стенде (127.0.0.1, сессия станции): после ПИНа открывается `/station` (пока 404 — страница в Task 4, достаточно увидеть адрес); меню — 6 пунктов; `/schedule/templates` уводит на `/station`; `/schedule?view=tasks` открывается и показывает задачи дня; `/knowledge` открывается, кнопок правки/создания нет, комментарий оставить можно. Если `/schedule` для сотрудника без `schedule.view_all` не показывает вкладку задач — записать в отчёт и исправить проверку вкладки так, чтобы `schedule.review` её открывал.
- [ ] **Step 4:** `pnpm exec tsc --noEmit && pnpm lint` — чисто; `node --test --experimental-strip-types "src/lib/workstation/*.test.mts"` — проходят.
- [ ] **Step 5: Commit** — `Рабочая станция: вход на главную, меню станции`.

### Task 4: Страница «Главная» станции, блоки «Резервы сегодня» и «Задачи на сегодня»

**Files:**
- Create: `src/app/(dashboard)/station/page.tsx`, `src/app/(dashboard)/station/actions.ts`, `src/app/(dashboard)/station/_components/station-header.tsx`, `reservations-block.tsx`, `tasks-block.tsx`, `block-frame.tsx`
- Create: `src/lib/workstation/home-reservations.ts`, `home-reservations.test.mts`, `src/lib/workstation/home-tasks.ts`, `home-tasks.test.mts`
- Modify: `src/app/(dashboard)/crm/hall/page.tsx`, `src/app/(dashboard)/crm/hall/_components/hall-client.tsx` (параметр `?reservation=<id>&date=<YYYY-MM-DD>`)

**Interfaces:**
- Consumes: `station_home_blocks()` (Task 1), `enabledHomeBlocks` (Task 2), `HallDay`/`HallReservation` (`src/lib/hall/types.ts`), `TaskOccurrence`, `taskStatus` (`src/lib/schedule/tasks.ts`), `TaskReport` (`schedule/tasks/tasks-client.tsx:1085`), `useAutoRefresh` + `RefreshFailedNotice` (`people/payroll/_components/auto-refresh.tsx`), `HomeSection`/`BlockError` (`dashboard/_components/section`).
- Produces:
  - `export function pickUpcoming(reservations: HallReservation[], limit?: number): { rows: HallReservation[]; restCount: number; restAfter: string | null; seatedTables: number }` — `state === "booked"`, по `startsAt`; опоздавшие (начало в прошлом, ещё `booked`) — тоже в списке, первыми; `limit` по умолчанию 5; `seatedTables` — число столов у `state === "seated"`.
  - `export function summarizeTasks(rows: TaskOccurrence[]): { done: number; total: number; rows: TaskOccurrence[] }` — `done` = `completed`; порядок: `submitted`, затем по `deadline_at`; статус выводится существующими подписями `taskStatus` (*решение плана*: без новых формулировок, чтобы подписи совпадали с разделом «Задачи»).
  - `actions.ts` (`"use server"`): `refreshReservationsBlock(): Promise<ActionResult<ReservationsBlockData>>`, `refreshTasksBlock(): Promise<ActionResult<TasksBlockData>>` — каждый через `actionResult(…, "Не удалось обновить блок")`. Резервы — `rpc("crm_hall_day", { p_venue: <venue станции>, p_date: null })` + `pickUpcoming`; задачи — select `schedule_task_occurrences` пользовательским клиентом по заведению станции и `business_date` (RLS пускает с `schedule.review`).
  - `page.tsx`: вне станции (`getCachedWorkstationState().kind !== "station"`) → `redirect("/dashboard")`; иначе шапка + включённые блоки по порядку, каждый в своём `Suspense` и со своей ошибкой. Блоки `metrics`/`shift`/`payouts` — заглушки до Tasks 5–6 (рендер `null`).

- [ ] **Step 1: Тесты.** `home-reservations.test.mts`: 7 `booked` + 2 `seated` (3 стола) + 1 `cancelled` → 5 строк, `restCount: 2`, `restAfter` = начало 6-го, `seatedTables: 3`; `booked` с началом час назад идёт первым. `home-tasks.test.mts`: `[completed, submitted, assigned(deadline 20:00), in_progress(deadline 18:00)]` → `done 1, total 4`, порядок `submitted, in_progress, assigned, completed` (выполненные в конце).
- [ ] **Step 2: Прогнать — падают.**
- [ ] **Step 3: Реализовать** модули, actions, страницу и блоки по макету (`assets/2026-11-30-workstation-home.html`). Шапка: «Смена · <день недели, D месяца>», «<заведение> · рабочий день с HH:00 до HH:00», кнопка «+ Новый резерв» → `/crm/hall?create=reservation`. Строка резерва: время, имя и число гостей, стол, пометки (день рождения — `guest.flags.birthdayToday`, депозит — `deposit`, пожелания — `wishes`/`guest.prefs`); нажатие → `/crm/hall?reservation=<id>&date=<businessDate>`; низ: «Ещё N резервов после HH:MM · сейчас сидят за N столами»; ссылка «Все резервы →». Задачи: «Готово N из M» с полоской, строка — название, ответственный, срок, статус; нажатие → `TaskReport` в `Sheet` с `onSaved` → перезагрузка блока; ссылка «Все задачи →» `/schedule?view=tasks`.
- [ ] **Step 4:** В `hall-client.tsx` — эффект по образцу `create` (~стр. 321): прочитать `reservation`, вызвать `selectReservation(id)`, когда резерв есть в `day.reservations`, затем очистить параметр через `writeParams`. `page.tsx` «Зала» — добавить `reservation?: string` в `searchParams`.
- [ ] **Step 5:** Тесты проходят; `tsc` и `lint` чисто; на стенде в сессии станции главная открывается, оба блока показывают данные, нажатие на резерв открывает его в «Резервах», приёмка задачи из блока работает; обычный вход на `/station` → `/dashboard`.
- [ ] **Step 6: Commit** — `Рабочая станция: главная, блоки резервов и задач`.

### Task 5: Блоки «Показатели дня» и «Смена сейчас»

**Files:**
- Create: `src/lib/workstation/home-metrics.ts`, `home-metrics.test.mts`, `src/lib/workstation/home-shift.ts`, `home-shift.test.mts`
- Create: `src/app/(dashboard)/station/_components/metrics-block.tsx`, `shift-block.tsx`
- Modify: `src/app/(dashboard)/station/actions.ts`, `page.tsx`

**Interfaces:**
- Consumes: `station_home_metrics()`, `station_home_shift()` (Task 1); `effectiveMetrics` (`src/lib/sales/types.ts`).
- Produces:
  - `export function dayMetrics(raw: StationMetricsRaw): { turnover: number|null; checks: number|null; tips: number|null; deposits: number|null; vsLastWeek: number|null; empty: boolean }` — `vsLastWeek` = `(turnover/lastTurnover − 1)` только если оба дня `status === "complete"` и прошлый оборот > 0, иначе `null`; `empty` при `today === null`.
  - `export type ShiftStatus = { kind: "arrived"; at: string } | { kind: "late"; at: string; minutes: number } | { kind: "absent" } | { kind: "upcoming"; startsAt: string };`
  - `export function shiftStatus(p: { startsAt: string; arrivedAt: string | null }, now: Date): ShiftStatus` — `late`, если опоздание ≥ 1 полной минуты (*решение плана*: порог 1 минута, отдельной настройки допуска нет); `absent`, если `now ≥ startsAt` и `arrivedAt === null`; `upcoming` до начала.
  - `refreshMetricsBlock()`, `refreshShiftBlock()` в `actions.ts`.

- [ ] **Step 1: Тесты.** `dayMetrics`: оба `complete`, обороты 120 000 и 100 000 → `vsLastWeek 0.2`; сегодня `preliminary` → `vsLastWeek null`; `today null` → `empty true`; `overrides.turnover` перекрывает `calculated`. `shiftStatus`: начало 18:00, приход 17:55 → `arrived`; 18:07 → `late, minutes 7`; 18:00:40 → `arrived`; нет прихода, сейчас 18:10 → `absent`; сейчас 17:00 → `upcoming`.
- [ ] **Step 2: Прогнать — падают.**
- [ ] **Step 3: Реализовать.** Показатели: «Оборот» крупно, под ним «N чеков» и «+20% к прошлой пятнице» (или ничего), «Чаевые», «Депозиты»; пусто — «Данных о продажах за сегодня пока нет». Смена: аватар, имя, должность, время смены, статус — «Пришёл HH:MM»/«Пришла HH:MM» (зелёный), «Опоздал(а) на N мин» в роде по `gender` (янтарный), «Не отметился»/«Не отметилась» (красный), «Смена в HH:MM» (серый); при неизвестном роде — «Пришёл(а)», «Опоздал(а)», «Не отметился(ась)»; цвета статусов — по палитре бейджей из `docs/design-system.md`; ссылка «График →» `/schedule`.
- [ ] **Step 4:** Тесты, `tsc`, `lint`; на стенде — оба блока в сессии станции.
- [ ] **Step 5: Commit** — `Рабочая станция: показатели дня и смена сейчас`.

### Task 6: Блок «Выплаты сегодня» и отметка «Выдал(а)»

**Files:**
- Create: `src/app/(dashboard)/station/_components/payouts-block.tsx`
- Modify: `src/app/(dashboard)/station/actions.ts`, `page.tsx`
- Modify: `src/lib/audit/payroll-payout.tsx`, `src/lib/audit/action-categories.ts` (+ тест категорий, если коды не попадают в нужную категорию сами)

**Interfaces:**
- Consumes: `station_home_payouts()`, `station_payout_hand_out(p_row, p_done)` (Task 1).
- Produces: `refreshPayoutsBlock(): Promise<ActionResult<StationPayoutRow[]>>`, `markHandedOut(rowId: string, done: boolean): Promise<ActionResult<StationPayoutRow>>` (fallback «Не удалось отметить выдачу»).

- [ ] **Step 1: Тест журнала.** В `src/lib/audit/*.test.mts`, где проверяются спеки выплат (или новый `payroll-payout.test.mts`): для `payroll.payout_plan.handed_out` и `payroll.payout_plan.hand_out_cancelled` есть фраза (не общая подпись) и категория; фраза — «отметил(а), что выдал(а) на руки <имя> · <сумма>» / «снял(а) отметку о выдаче на руки <имя>».
- [ ] **Step 2: Прогнать — падает.**
- [ ] **Step 3: Реализовать.** Строка: имя, сумма (`issued` для выданных, `amount` для `planned`); `planned` — серым, подпись «Будет выдано в 14:00», без кнопки; выданная — кнопка «Выдал(а)»; после отметки — «Отдано HH:MM · <кто>», повторное нажатие по строке снимает отметку. После нажатия — тост «Отмечено» с кнопкой «Отменить» (`markHandedOut(id, false)`). Состояние строки обновляется из ответа действия, не ожиданием `revalidatePath`.
- [ ] **Step 4:** Тесты, `tsc`, `lint`; на стенде: отметить и снять отметку, в журнале — две записи; в «Зарплате» → «План выплат» суммы и статусы строки не изменились.
- [ ] **Step 5: Commit** — `Рабочая станция: выплаты сегодня и отметка «Выдал(а)»`.

### Task 7: Настройка «Главный экран станции» в карточке заведения

**Files:**
- Create: `src/app/(dashboard)/org/venues/[venueId]/_components/station-home-settings.tsx`
- Modify: `src/app/(dashboard)/org/venues/[venueId]/workstation-actions.ts` (`loadStationHome`, `saveStationHome`), `workstation-read.ts` (`readStationHome`), `_components/workstations-tab.tsx`
- Modify: `src/lib/audit/workstations-text.ts`, `src/lib/audit/workstations.tsx` (`LOOK`), `src/lib/audit/workstations.test.mts`

**Interfaces:**
- Consumes: `station_home_blocks(p_venue)`, `station_home_set(p_venue, p_blocks)` (Task 1); `normalizeHomeBlocks`, `HOME_BLOCK_META` (Task 2).
- Produces: `saveStationHome(venueId: string, blocks: HomeBlockSetting[]): Promise<ActionResult<HomeBlockSetting[]>>` (fallback «Не удалось сохранить главный экран»).

- [ ] **Step 1: Тест журнала.** `workstations.test.mts`: коды собирать из 456 **и** 462 (тот же регэксп по `ws_audit(`), ожидаемый список + `org.workstation.home_changed`; фраза — «изменил(а) главный экран станции».
- [ ] **Step 2: Прогнать — падает.**
- [ ] **Step 3: Реализовать.** Секция «Главный экран станции» на вкладке «Рабочие станции» (над списком станций), подзаголовок: «Что видит администратор смены сразу после входа. Одинаково на всех станциях заведения. Перетащите, чтобы поменять порядок.» Строки: ручка `GripVertical`, название, описание, `Switch`. Перетаскивание — по образцу `finance/accounts/_components/bank-account-groups-drawer.tsx` (PointerSensor `distance: 5` + KeyboardSensor). Сохранение сразу после переключения или перетаскивания; при ошибке — откат и тост с текстом ошибки.
- [ ] **Step 4:** Тест, `tsc`, `lint`; на стенде: выключить «Выплаты», переставить «Задачи» первыми → на станции главная перестраивается после обновления; в журнале одна запись на изменение.
- [ ] **Step 5: Commit** — `Рабочая станция: настройка главного экрана в карточке заведения`.

### Task 8: Справка и документация

**Files:**
- Modify: `docs/handbook/org/workstations.md` (главная станции, блоки, настройка, «Выдал(а)», задачи и база знаний на станции), справка «?» графика/задач, если там описана приёмка (`schedule-help.tsx`) — приёмка возможна и на станции
- Modify: `CLAUDE.md` (абзац «Рабочая станция»: набор станции — 11 кодов, `/station`, RPC блоков берут заведение и день из `ws_context`, `payroll.hand_out` вне станции ничего не открывает), `docs/README.md` (строка станции: ссылка на спеку главной и этот план)

- [ ] **Step 1:** Обновить тексты с точки зрения пользователя (без RPC и колонок в справке).
- [ ] **Step 2:** Полный прогон: `pnpm exec tsc --noEmit && pnpm lint && node --test --experimental-strip-types "src/lib/workstation/*.test.mts" "src/lib/audit/*.test.mts"` и SQL-тесты `workstation-permissions.sql`, `workstation-registration.sql`, `workstation-home.sql` — без ошибок. `workstation-permissions.sql` может сверять старый набор из 7 кодов — обновить ожидание на 11.
- [ ] **Step 3: Commit** — `Рабочая станция: справка и документация главной`.

## Порядок выкатки

Миграция 463 и приложение выкатываются вместе: мерж в `main` прод не выкатывает, деплой в Coolify ручной.

1. Применить 463 на проде под `supabase_admin` одной транзакцией:
   `psql -U supabase_admin -1 -v ON_ERROR_STOP=1 -f 463_workstation_home.sql`.
   Под `supabase_admin` — потому что функции главной зовут private-функции станции из 455/456, которыми на проде владеет `supabase_admin`; применённая под `postgres` миграция падает на собственной проверке в конце (иначе прошла бы, а каждый блок станции падал бы с «permission denied»). Своих `begin/commit` в файле нет, поэтому `-1` безопасен.
2. Сразу после — строка в журнал миграций: `insert into supabase_migrations.schema_migrations(version, name) values ('463', 'workstation_home');`.
3. Сразу нажать Redeploy приложения в Coolify, не откладывая:
   - если приложение выкатить раньше 463, вход на станции ведёт на `/station`, а каждый блок показывает «Не удалось загрузить» — функций главной ещё нет;
   - если 463 применить задолго до выкатки, старый переключатель «Доступ к рабочей станции» на странице прав выдаёт ролям, включённым в этом промежутке, только `workstation.access`, без `payroll.hand_out`: у их сотрудников блок «Выплаты» скрыт, а проверка миграции («нет роли с доступом без права выдачи») прошла один раз в момент применения и этого уже не поймает.
4. После выкатки — сверить, что ни у одной роли нет `workstation.access` без `payroll.hand_out` (тот же запрос, что в проверке в конце 463), и открыть станцию: после ПИНа — «Главная» со всеми блоками.
