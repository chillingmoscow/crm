# CRM гостей, этап 1: столы, брони и экран «Зал» — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Хостес ведёт брони и рассадку на экране «Зал» (столы / резервы / таймлайн, обзор, посадка без брони, бронь в 4 шага, мини-карточка гостя); гость — один на всю сеть, с историей визитов и опозданий.

**Architecture:** Гость переводится с заведения на аккаунт (миграция 431): связь с клиентом Quick Resto уходит в отдельную таблицу ссылок по заведениям, дубли ловятся по ключу телефона. Столы и брони — миграция 432: справочник `venue_tables`, `reservations` + `reservation_tables` с исключающим ограничением по времени на каждый стол, одна SECURITY DEFINER команда броней с идемпотентным ключом и одна функция чтения дня. Статусы, таймеры, загрузка и депозит считаются чистыми функциями `src/lib/hall/*.ts`, которыми пользуются и экран, и тесты. Экран — `/crm/hall`, клиентские компоненты поверх серверных действий.

**Tech Stack:** Next.js 15 server actions, Supabase Postgres (plpgsql, `btree_gist`), React 19, shadcn/ui, node:test.

**Spec:** `docs/superpowers/specs/2026-11-28-guest-crm-hostess-design.md` (этап 1 + раздел «Где хранить гостя» + «Решения автора»). Прототип, на который равняется вёрстка: `docs/design/mockups/hostess-floor.html` (финальная версия, v11).

## Global Constraints

- Номера миграций: 431 и 432 — следующие после `git ls-tree --name-only origin/main supabase/migrations/ | tail -1` (на 29.11.2026 — 430; сначала были 420 и 421, потом 424 и 425; main занял 426–430 раньше, поэтому перенумерованы ещё раз); перепроверить перед мержем.
- Функции в миграциях: `set search_path = public, pg_catalog` (у существующих функций гостей — `''`, их стиль сохраняем при `create or replace`); `revoke … from public, anon` и явный `grant … to authenticated`/`service_role`; в конце миграции проверка `has_function_privilege('anon', …, 'execute')` → `raise exception`; RLS с `(select …)`; композитные FK с композитными индексами; без `CONCURRENTLY`.
- Тексты `raise exception` — по-русски; действия из браузера — `actionResult(fn, "<русский fallback>")`, клиент — `unwrapAction`.
- Права: `crm.view_reservations` — видеть «Зал»; `crm.manage_reservations` — создать, посадить, изменить, пересадить, продлить, закрыть; `crm.cancel_reservation` — отменить, «не пришли». Подробности гостя (телефон, заметки) — только с `crm.view_guest_details`. Справочник столов — `org.manage_venues`. Роль «Хостес» (`custom_hostess`) уже получает все шесть прав сидом 167 — не меняем.
- Рабочая станция в этом этапе — **только точка проверки**: `private.crm_hall_device_allowed() returns boolean` (сейчас `true`), вызывается в команде броней перед любым изменением. Её содержимое заменит дизайн рабочей станции (`docs/superpowers/specs/2026-11-28-workstation-design.md`, отдельная сессия).
- Время: пояс и граница дня — `sales_settings.timezone` / `sales_settings.day_start_hour`; бронь на 01:00 принадлежит вечеру предыдущего дня. «Сейчас» для первой отрисовки приходит с сервера.
- Статусы (пороги из спеки, дословно): «Скоро придут» ≤ 30 мин; «Ждём сейчас» 0–5 мин; «Опаздывают» с 5 мин (жёлтым), с 15 мин (красным); с 30 мин предлагается «Не пришли»; «Заканчивают» — до конца ≤ 15 мин **и** на столе есть следующая бронь; «Время вышло» — конец прошёл, стол не закрыт. Неявка и «пришли» сами не ставятся.
- Депозит VIP: цена часа × каждый начатый час, сумма по VIP-столам брони; пересчёт при «Продлить»; ручная сумма или «без депозита» — только с причиной; это расчёт, не платёж.
- UI — по `docs/design-system.md`: шапка списка с периодом, вкладки представления (`workspace-tabs`), `OverviewToggle` справа в строке вкладок, `MetricStrip`, `EditDrawer` 520px, `StatusBadge`, `ConfirmDialog`, `DataTable`, `PeriodStepper`; одна кривая `--ease-soft`; появление — только поверх уже видимого содержимого (`prefers-reduced-motion` выключает). Экран рассчитан на большой монитор и мышь; на телефоне — только просмотр карточками (без бронирования).
- Журнал: `crm.reservation.<глагол>` (`created|updated|seated|moved|extended|finished|cancelled|no_show|reverted`) и `crm.venue_table.<глагол>` — одна строка на команду; фразы — `src/lib/audit/crm-hall.tsx`, подключить в `format.tsx`.
- Чистые модули `src/lib/hall/*.ts` импортируют только относительные `./x.ts` и типы — их гоняет `node --test --experimental-strip-types`.
- Handbook: `docs/handbook/crm/hall.md` + ссылка из `docs/handbook/crm/index.md`.

## Review Focus

- Бронь на 00:30–03:00, сделанная в 22:00: показывается в сегодняшнем вечере, а не завтра; таймлайн и «Ждём сегодня» её видят. Тест — Task 1 (`businessDate after midnight`) и Task 3 (`hall day includes after-midnight booking`).
- Две хостес одновременно бронируют один стол на пересекающееся время: вторая получает «Стол уже занят в это время», а не две брони. Тест — Task 3 (`overlap rejected by constraint`).
- Телефоны «8 916 482-42-18», «+7 (916) 4824218», «79164824218» — один гость, дубль не создаётся; бронь нового гостя с таким телефоном привязывается к существующему. Тест — Task 1 (`phoneKey normalizes`) и Task 2 (`same phone links one guest`).
- Гость пришёл раньше времени брони: опоздание 0, конец брони не сдвигается; пришёл без брони — в опоздания не считается. Тест — Task 1 (`early arrival is not late`, `walk-in has no lateness`) и Task 3 (`seat early stores late 0`).
- «Продлить» упирается в следующую бронь этого стола: понятный отказ с именем и временем следующей брони, депозит пересчитан только при успехе. Тест — Task 3 (`extend into next booking rejected`) и Task 1 (`deposit per started hour`).

---

### Task 1: Чистые функции зала

**Files:**
- Create: `src/lib/hall/types.ts`, `src/lib/hall/status.ts`, `src/lib/hall/time.ts`, `src/lib/hall/deposit.ts`, `src/lib/hall/phone.ts`
- Test: `src/lib/hall/status.test.mts`, `src/lib/hall/time.test.mts`, `src/lib/hall/deposit.test.mts`, `src/lib/hall/phone.test.mts`

**Interfaces:**
- Produces:
  ```ts
  // types.ts — минуты считаются от полуночи начала рабочего дня, «ночь» > 1440
  export type ReservationState = "booked" | "seated" | "finished" | "cancelled" | "no_show";
  export type Channel = "call" | "telegram" | "whatsapp" | "instagram" | "walk_in";
  export type HallTable = { id: string; hallId: string; code: string; name: string; minGuests: number; maxGuests: number;
    console: "ps4" | "ps5" | null; isVip: boolean; vipHourPrice: number | null; sortOrder: number; closedToday: boolean };
  export type HallReservation = { id: string; revision: number; tableIds: string[]; guestId: string | null; startMin: number;
    durationMin: number; partySize: number; state: ReservationState; confirmed: boolean; arrivedMin: number | null;
    finishedMin: number | null; channel: Channel; lateMin: number | null };
  export type DisplayStatus = "free" | "soon" | "due" | "late" | "late_red" | "noshow_prompt" | "seated" | "ending" | "over" | "closed";
  export type StatusTone = "success" | "info" | "neutral" | "warning" | "danger";
  // status.ts
  export function reservationStatus(r: HallReservation, nowMin: number, hasNextOnTable: boolean): { status: DisplayStatus; minutes: number };
  export function tableState(t: HallTable, rs: HallReservation[], nowMin: number):
    { status: DisplayStatus; current: HallReservation | null; next: HallReservation | null; freeUntilMin: number | null };
  export function statusTone(s: DisplayStatus): StatusTone;
  export function statusLabel(s: DisplayStatus, minutes: number): string; // «Опаздывают 12 мин», «Время вышло», …
  export function lateness(startMin: number, arrivedMin: number, channel: Channel): number; // 0 для walk_in и раннего прихода
  export function occupancyAt(tables: HallTable[], rs: HallReservation[], atMin: number, nowMin: number): number; // доля 0..1
  export function fitsTable(t: HallTable, rs: HallReservation[], q: { startMin: number; durationMin: number; partySize: number; console?: boolean; vip?: boolean }): { ok: true; nextStartMin: number | null } | { ok: false; reason: "closed" | "small" | "busy" | "no_console" | "not_vip"; busyUntil?: number };
  // time.ts
  export function businessDate(atIso: string, timezone: string, dayStartHour: number): string; // "2026-11-28"
  export function toDayMinutes(atIso: string, businessDate: string, timezone: string): number;
  export function parseClock(input: string): number | null; // «2310», «23:10», «23.10» → 1390; часы < 6 → +1440
  export function parseDuration(input: string): number | null; // «2,5» → 150, «2:15» → 135, «90» → 90; 30..600
  export function formatClock(min: number): string; formatDuration(min: number): string; // «2 ч 30 мин»
  // deposit.ts
  export function depositFor(tables: HallTable[], durationMin: number): number; // Σ vipHourPrice × ceil(durationMin/60)
  // phone.ts
  export function phoneKey(raw: string | null | undefined): string | null; // последние 10 цифр, иначе null
  ```

- [ ] **Step 1: Write the failing tests**
  - `status.test.mts`: `soon at 30 min` (start 1230, now 1200 → `soon`); `due within 5 min` (now 1233 → `due`); `late yellow at 5` (now 1235 → `late`, minutes 5); `late red at 15` (now 1245 → `late_red`); `noshow prompt at 30` (now 1260 → `noshow_prompt`); `ending only with next booking` (seated, end in 10 min: `hasNextOnTable=true` → `ending`, `false` → `seated`); `over after end` (now = end + 45 → `over`, minutes 45); `cancelled table is free`; `tableState freeUntil = next start`; `statusLabel late` → `"Опаздывают 12 мин"`; `early arrival is not late` (`lateness(1230, 1220, "call") === 0`); `walk-in has no lateness` (`lateness(1230, 1250, "walk_in") === 0`); `fitsTable small` (partySize 6, max 4 → `small`); `fitsTable busy` returns `busyUntil`; `occupancyAt counts multi-table booking once per table`.
  - `time.test.mts`: `businessDate after midnight` (`"2026-11-29T01:30:00+03:00"`, `Europe/Moscow`, 9 → `"2026-11-28"`); `toDayMinutes after midnight` → `1530`; `parseClock` cases `"2310"→1390`, `"0:30"→1470`, `"25:00"→null`, `"23"→null`; `parseDuration` `"2,5"→150`, `"2:15"→135`, `"10"→600`, `"20"→null`.
  - `deposit.test.mts`: `deposit per started hour` (3000 ₽/ч, 150 мин → 9000); `two vip tables summed`; `non-vip table adds 0`.
  - `phone.test.mts`: `phoneKey normalizes` — `"8 916 482-42-18"`, `"+7 (916) 4824218"`, `"79164824218"` → `"9164824218"`; `"@igor"` → `null`; `"12345"` → `null`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test --experimental-strip-types "src/lib/hall/*.test.mts"`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement the five modules** with the signatures above. `businessDate`/`toDayMinutes` — через `Intl.DateTimeFormat` с `timeZone` (без сторонних библиотек), как в `src/lib/sales` для `day_start_hour`.

- [ ] **Step 4: Run tests to verify they pass** — same command, expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/hall
git commit -m "Зал: статусы, время, депозит и ключ телефона — чистые функции"
```

### Task 2: Миграция 431 — гость на уровне аккаунта

**Files:**
- Create: `supabase/migrations/431_guest_account_scope.sql`, `supabase/tests/guest-account-scope.sql`
- Modify: `supabase/tests/guest-crm.sql`, `supabase/tests/guest-notifications.sql` (под новую модель), `src/lib/guests/types.ts`, `src/types/database.ts` (точечно)

**Interfaces:**
- Consumes: всё из миграции 292.
- Produces:
  - `private.crm_guests`: `venue_id` → nullable (заведение, где гость появился; только для истории), новые колонки `phone_key text`, `logins jsonb not null default '[]'` (`[{kind:"telegram"|"whatsapp"|"instagram", value}]`), `cars text[] not null default '{}'`, `rules_ack_at timestamptz`, `face_id boolean not null default false`; `unique (account_id, phone_key) where phone_key is not null and archived_at is null`; уникальности `(venue_id, qr_id)`/`(venue_id, legacy_id)` переезжают в ссылки.
  - `private.crm_guest_links(account_id uuid, venue_id uuid, guest_id uuid, qr_id bigint, source_data jsonb, missing boolean not null default false, updated_at)` — PK `(venue_id, qr_id)`, FK `(account_id, venue_id)` → venues, `guest_id` → `crm_guests(id) on delete cascade`, индекс `(account_id, guest_id)`. Данные `source_data`/`qr_id` существующих гостей переносятся сюда.
  - `private.crm_phone_key(text) returns text` — та же логика, что `phoneKey` из Task 1.
  - `private.crm_guest_scope(v uuid, writing boolean, details boolean)` — без изменений сигнатуры, возвращает аккаунт.
  - `crm_guest_list`, `crm_guest_detail`, `crm_guest_command`: фильтр по `account_id` вместо `venue_id`; `data` = `source_data` ссылки **текущего** заведения (группа, скидка) `||` `local_data`; команда принимает новые поля патча (`logins`, `cars`, `faceId`) и пересчитывает `phone_key` из `contacts`; при конфликте `phone_key` → `raise exception 'Гость с таким телефоном уже есть: %'` (имя).
  - `public.crm_guest_find_or_create(p_venue uuid, p_name text, p_contact_kind text, p_contact text, p_request uuid) returns jsonb` (`{id, created}`) — права: `crm.manage_guests` **или** `crm.manage_reservations`; телефон с известным `phone_key` → существующий гость; иначе новый с `local_data.name` и контактом. Нужна броне (Task 3/10) и посадке.
  - `public.crm_guest_search(p_venue uuid, p_query text) returns jsonb` — до 6 гостей аккаунта по имени, `phone_key` (от 2 цифр) или логину; поля: `id, name, phone` (только с `view_guest_details`), `group, discount` (текущего заведения), `flags {regular, faceId, birthdayToday}`; статистика (`visits, late, avgLate, noshow, cancel`) подставляется в Task 3 через `private.crm_guest_stats`.
  - `crm_guest_publish` / `crm_guest_import_legacy`: пишут в `crm_guest_links`; новый клиент QR ищет гостя аккаунта по `phone_key` из `contacts`, иначе создаёт; «пропал из источника» помечает ссылку (`missing`), а не гостя.

- [ ] **Step 1: Write `supabase/tests/guest-account-scope.sql`** (откат в конце, как `guest-crm.sql`):
  - `same phone links one guest`: два `crm_guest_find_or_create` с `"8 916 482-42-18"` и `"+79164824218"` → один `id`, второй `created=false`.
  - `guest visible from second venue`: гость, созданный в заведении A, находится `crm_guest_list` из заведения B того же аккаунта; из другого аккаунта — нет.
  - `group shown per venue`: две ссылки QR с разными группами → `crm_guest_detail` из A и из B показывает свою группу.
  - `duplicate phone on update rejected`: правка контакта на чужой телефон → текст `Гость с таким телефоном уже есть`.
  - `reservation right can create minimal guest`: роль только с `crm.manage_reservations` создаёт гостя через `crm_guest_find_or_create`, но `crm_guest_command('update', …)` получает `Нет доступа к гостям`.
  - `anon cannot execute` для обеих новых публичных функций.
- [ ] **Step 2: Write the migration** (одна транзакция): колонки, перенос данных в ссылки, заполнение `phone_key` у существующих 16 гостей (дубли телефона → оставить `null` и записать в историю `phone_conflict`), пересоздание функций, проверка прав в конце.
- [ ] **Step 3: Apply and run SQL tests**

Run: `pnpm db:reset && for f in guest-crm guest-notifications guest-account-scope; do psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -v ON_ERROR_STOP=1 -f supabase/tests/$f.sql || exit 1; done`
Expected: no `ERROR`.

- [ ] **Step 4: Update `src/lib/guests/types.ts`** (`guestDataSchema` + `logins`, `cars`, `faceId`) и типы БД; `pnpm exec tsc --noEmit` → без новых ошибок; экран `/crm/guests` открывается и ищет как раньше (проверка в браузере на 127.0.0.1).
- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/431_guest_account_scope.sql supabase/tests src/lib/guests/types.ts src/types/database.ts
git commit -m "Миграция 431: гость один на всю сеть, связи с Quick Resto по заведениям"
```

### Task 3: Миграция 432 — столы и брони

**Files:**
- Create: `supabase/migrations/432_hall_reservations.sql`, `supabase/tests/hall-reservations.sql`
- Modify: `src/types/database.ts` (точечно)

**Interfaces:**
- Consumes: `crm_guest_find_or_create`, `crm_guest_search`, `private.crm_phone_key` (Task 2); `public.has_permission`, `public.get_active_venue_id`, `public.sales_settings`.
- Produces:
  - `create extension if not exists btree_gist with schema extensions;` и `unique (venue_id, id)` на `public.venue_halls`.
  - `public.venue_tables(id, account_id, venue_id, hall_id, code text check (length(trim(code)) between 1 and 8), name text check (length(trim(name)) between 1 and 60), min_guests int check (min_guests between 1 and 60), max_guests int check (max_guests >= min_guests and max_guests <= 60), console text check (console in ('ps4','ps5')), is_vip boolean not null default false, vip_hour_price numeric(12,2) check (vip_hour_price >= 0), sort_order int not null default 0, closed_on date, archived_at, archived_by, created_by, created_at, updated_at, unique (account_id, id), unique index (venue_id, lower(code)) where archived_at is null, FK (account_id, venue_id) → venues, FK (venue_id, hall_id) → venue_halls(venue_id, id))`. `closed_on` = «не используется сегодня» (дата рабочего дня).
  - `public.reservations(id, account_id, venue_id, guest_id uuid null → private.crm_guests(id), business_date date not null, starts_at timestamptz not null, duration_min int not null check (duration_min between 30 and 900), party_size int not null check (party_size between 1 and 60), state text not null default 'booked' check (state in ('booked','seated','finished','cancelled','no_show')), confirmed boolean not null default true, arrived_at, finished_at, late_min int check (late_min >= 0), channel text not null check (channel in ('call','telegram','whatsapp','instagram','walk_in')), wishes text check (length(wishes) <= 2000), wants jsonb not null default '{}' ({console, vip}), cars text[] not null default '{}', hookah jsonb ({prepare, mix}), rules_ack boolean not null default false, deposit jsonb ({calculated, final, reason, changedBy}), voided boolean not null default false, revision int not null default 1, created_by, created_at, updated_at, unique (account_id, id))`.
  - `public.reservation_tables(account_id, reservation_id, table_id, period tstzrange not null, active boolean not null default true, primary key (reservation_id, table_id), FK (account_id, reservation_id) → reservations on delete cascade, FK (account_id, table_id) → venue_tables, exclude using gist (table_id with =, period with &&) where (active))`. `active=false` при `cancelled`/`no_show`/`voided`; при `finished` `period` укорачивается до `finished_at`; при `seated` начало `period` = `arrived_at`, конец не меняется.
  - `private.crm_hall_device_allowed() returns boolean` — `true` (см. Global Constraints).
  - `private.crm_guest_stats(p_account uuid, p_guest uuid) returns jsonb` — `{visits, late, avgLate, noshow, cancel, lastVisit}` по броням аккаунта (`finished`/`seated` — визит; `late_min > 0` — опоздание; `voided` не считаются); `crm_guest_search` и `crm_hall_day` её подставляют.
  - `public.crm_hall_day(p_venue uuid, p_date date) returns jsonb` — `crm.view_reservations`; `{now, businessDate, timezone, dayStartHour, halls[], tables[], reservations[] (с tableIds, guest {id, name, phone?, flags, stats, note?, mixes:null}), canManage, canCancel}`; брони дня — по `business_date`.
  - `public.crm_reservation_command(p_venue uuid, p_action text, p_id uuid, p_revision int, p_request uuid, p_input jsonb) returns jsonb` (`{id, revision}`), идемпотентно по `p_request` (как `crm_guest_command`). Действия и права:
    - `create` (`manage`): `{guest:{id}|{name,contactKind,contact}, startsAt, durationMin, partySize, tableIds[], channel, wants, wishes}`; гость — через `crm_guest_find_or_create`; `business_date` считается в базе по `sales_settings`; депозит считается в базе той же формулой, что `depositFor`.
    - `walk_in` (`manage`): `{tableIds, partySize, guest?}` → сразу `seated`, `channel='walk_in'`, `starts_at=arrived_at=now()`, длительность — до следующей брони на этих столах или 180.
    - `update` (`manage`): дата, время, длительность, гостей, столы, гость, канал, пожелания; не считается отменой.
    - `details` (`manage`): `{cars, hookah, rulesAck, wishes, channel, phone}`; `rulesAck=true` ставит гостю `rules_ack_at`, новые номера машин добавляются гостю.
    - `deposit` (`manage`): `{final, reason}`; `final=0` — «без депозита»; причина обязательна → `'Укажите причину'`.
    - `seat` (`manage`): `arrived_at=now()`, `late_min=lateness(...)`; `move` (`manage`): `{tableIds}`; `extend` (`manage`): `{durationMin}` с пересчётом депозита; `finish` (`manage`); `cancel`, `no_show` (`cancel`).
    - `revert` (тот же автор, ≤ 5 мин после действия): откат последнего `seat`/`walk_in`/`create`/`finish` (для `create`/`walk_in` — `voided=true`).
    - Перед любым изменением: `if not private.crm_hall_device_allowed() then raise exception 'Брони меняются только с рабочей станции заведения'`.
    - Нарушение исключающего ограничения → `'Стол % уже занят в это время: %, %–%'` (код, имя, время) — ловить `exclusion_violation`.
    - Каждое действие — одна строка `audit_logs` `crm.reservation.<глагол>` с `details` (что поменялось).
  - RLS: `venue_tables` select — участник заведения с `crm.view_reservations` или `org.manage_venues`; insert/update — `org.manage_venues` (правка из карточки заведения прямыми запросами под RLS + `.select("id")`); `reservations`/`reservation_tables` — select по `crm.view_reservations`, запись только через команду.
- [ ] **Step 1: Write `supabase/tests/hall-reservations.sql`** (откат в конце): `overlap rejected by constraint` (две брони на один стол 21:00–23:00 и 22:00–00:00 → текст `уже занят`); `multi-table booking blocks both tables`; `seat early stores late 0`; `seat late stores minutes` (начало = now() − 12 мин → `late_min=12`); `extend into next booking rejected`; `deposit recalculated on extend` (3000/ч, 120 → 180 мин: 6000 → 9000); `deposit override needs reason`; `cancel needs cancel right`; `walk_in not counted as late`; `voided not counted in stats`; `hall day includes after-midnight booking` (начало 00:30 следующих суток → в `crm_hall_day` предыдущего рабочего дня); `request key retry returns same result`; `device check blocks writes` (подменить `crm_hall_device_allowed` на `false` внутри транзакции → текст `только с рабочей станции`); `anon cannot execute` для `crm_hall_day`, `crm_reservation_command`.
- [ ] **Step 2: Write the migration** (одна транзакция) по описанию выше.
- [ ] **Step 3: Apply and run**

Run: `pnpm db:reset && psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -v ON_ERROR_STOP=1 -f supabase/tests/hall-reservations.sql`
Expected: no `ERROR`.

- [ ] **Step 4: Types** — новые таблицы в `src/types/database.ts`; `pnpm exec tsc --noEmit`.
- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/432_hall_reservations.sql supabase/tests/hall-reservations.sql src/types/database.ts
git commit -m "Миграция 432: столы заведения и брони — пересечения, опоздания, депозит"
```

### Task 4: Серверные действия зала и столов

**Files:**
- Create: `src/app/(dashboard)/crm/hall/actions.ts` (`"use server"`), `src/lib/hall/schema.ts` (zod входов), `src/lib/hall/map.ts` (ответ `crm_hall_day` → типы Task 1)
- Create: `src/app/(dashboard)/org/venues/[venueId]/table-actions.ts` (`"use server"`)
- Test: `src/lib/hall/map.test.mts`

**Interfaces:**
- Consumes: RPC из Task 2–3; `actionResult`/`unwrapAction` (`src/lib/actions/result.ts`); `getCachedActiveAccountId`, `getCachedPermissions` (`src/lib/supabase/server.ts`); `writeAuditEvent` — только для столов (брони журналит RPC).
- Produces:
  ```ts
  export type HallDay = { now: string; businessDate: string; timezone: string; dayStartHour: number; nowMin: number;
    halls: { id: string; name: string }[]; tables: HallTable[]; reservations: (HallReservation & { guest: HallGuest | null;
    wishes: string | null; cars: string[]; deposit: Deposit | null; hookah: Hookah | null; rulesAck: boolean })[];
    canManage: boolean; canCancel: boolean; canSeeDetails: boolean };
  export type HallGuest = { id: string; name: string; phone: string | null; flags: { regular: boolean; faceId: boolean; birthdayToday: boolean; oftenLate: boolean };
    stats: { visits: number; late: number; avgLate: number; noshow: number; cancel: number }; note: string | null; prefs: string[]; mixes: null };
  export type Deposit = { calculated: number; final: number; reason: string | null; changedBy: string | null };
  export type Hookah = { prepare: boolean; mix: string | null };
  export type GuestHit = HallGuest & { group: string | null; discount: number | null };
  // schema.ts
  export type ReservationAction = "create" | "walk_in" | "update" | "details" | "deposit" | "seat" | "move" | "extend"
    | "finish" | "cancel" | "no_show" | "revert";
  export const reservationInputSchema: Record<ReservationAction, z.ZodTypeAny>; // входы действий из Task 3
  export type ReservationCommandInput = { id?: string; revision?: number; request: string; input: unknown };
  export function mapHallDay(raw: unknown): HallDay; // map.ts
  // actions.ts
  export async function loadHallDay(date: string): Promise<ActionResult<HallDay>>;
  export async function searchGuests(query: string): Promise<ActionResult<GuestHit[]>>;
  export async function reservationCommand(action: ReservationAction, input: ReservationCommandInput): Promise<ActionResult<{ id: string; revision: number }>>;
  // table-actions.ts — триплет по CONVENTIONS: saveVenueTable, archiveVenueTable, restoreVenueTable, deleteVenueTable, reorderVenueTables
  ```
  `oftenLate` = `late / visits ≥ 0.3` (как в прототипе), считается в `mapHallDay`.
- [ ] **Step 1: Failing test** `map.test.mts`: `maps after-midnight start to minutes > 1440`; `oftenLate threshold 30%`; `phone hidden without details right` (`canSeeDetails=false` → `guest.phone === null`).
- [ ] **Step 2: Run** `node --test --experimental-strip-types src/lib/hall/map.test.mts` → FAIL.
- [ ] **Step 3: Implement** `map.ts`, `schema.ts`, оба файла действий (fallback-тексты: «Не удалось загрузить зал», «Не удалось сохранить бронь», «Не удалось сохранить стол»).
- [ ] **Step 4: Run** tests → PASS; `pnpm exec tsc --noEmit && pnpm lint` → без ошибок.
- [ ] **Step 5: Commit** `git commit -m "Зал: серверные действия броней и справочника столов"`.

### Task 5: Вкладка «Столы» в карточке заведения

**Files:**
- Create: `src/app/(dashboard)/org/venues/[venueId]/_components/venue-tables-tab.tsx`
- Modify: `src/app/(dashboard)/org/venues/[venueId]/_components/venue-detail-page.tsx` (вкладка `tables` «Столы», при `org.manage_venues`), `page.tsx` (данные столов и залов)

**Interfaces:** Consumes `table-actions.ts` (Task 4).

- [ ] **Step 1:** Список по залам (`DataTable`, группировка по залу): код, название, вместимость «2–4», приставка, VIP и цена часа, порядок (перетаскивание или стрелки); «Добавить стол» → `EditDrawer` (форма по разделу «Панели · Форма»); архив/восстановление/удаление — `ArchiveConfirmDialog`/`HardDeleteConfirmDialog`; «Не используется сегодня» — переключатель в строке.
- [ ] **Step 2:** Проверка в браузере (127.0.0.1, `TZ=UTC`): создать 3 стола в двух залах, переименовать, архивировать, повторяющийся код → «Стол с таким номером уже есть».
- [ ] **Step 3: Commit** `git commit -m "Заведение: справочник столов"`.

### Task 6: Страница «Зал» — каркас, обзор, живое обновление

**Files:**
- Create: `src/app/(dashboard)/crm/hall/page.tsx`, `loading.tsx`, `error.tsx`, `_components/hall-client.tsx`, `_components/hall-header.tsx`, `_components/hall-overview.tsx`, `_components/hall-help.tsx`, `src/lib/hall/use-hall-day.ts`
- Modify: `src/components/shared/nav-sections.ts` (раздел «Гости» → пункты «Зал» `/crm/hall` по `crm.view_reservations` и «База гостей» `/crm/guests`), `src/components/shared/palette-actions.ts` («Новая бронь» → `/crm/hall?create=reservation`)

**Interfaces:**
- Consumes: `loadHallDay`, `HallDay`, функции Task 1.
- Produces: `useHallDay(initial: HallDay, date: string): { day: HallDay; nowMin: number; refresh(): Promise<void>; apply(result) }` — тикает `nowMin` раз в секунду от серверного `now`; подтягивает изменения других устройств (Realtime на `reservations` текущего заведения с последующим `loadHallDay`, при ошибке подписки — опрос раз в 20 с; без записи из обработчика — урок `kb_threads_realtime_writeback_loop`). Состояние вида/зала/обзора — в адресе (`?view=cards|list|timeline&hall=<id>`) и cookie обзора (`useOverviewOpen("crm.hall.overview")`).

- [ ] **Step 1:** Страница с серверной первой отрисовкой (день, «сейчас» с сервера). Шапка: «Зал», `PeriodStepper` по дням + «Сегодня», справа иконки «Залы» (меню с «занято N из M», точка при выбранном зале) и «Подобрать стол», главная «Новая бронь». Вкладки «Столы», «Резервы · N», «Таймлайн»; справа `OverviewToggle`.
- [ ] **Step 2:** Обзор — `MetricStrip` (В зале сейчас / Загрузка + пик / Ждём сегодня + опаздывают / Оборачиваемость + среднее время) и график загрузки по часам (`occupancyAt` по каждому часу; было — тёмным, по броням — `bg-brand/35`, текущий час — brand). Числа — `AnimatedNumber`.
- [ ] **Step 3:** Справка «?» в верхней панели для этой страницы — таблица статусов с правилами (тексты из спеки).
- [ ] **Step 4:** Проверка: две вкладки браузера — бронь, созданная в одной, появляется во второй без перезагрузки; `prefers-reduced-motion` — без анимаций.
- [ ] **Step 5: Commit** `git commit -m "Зал: страница, обзор и живое обновление"`.

### Task 7: Вид «Столы» и посадка без брони

**Files:**
- Create: `src/app/(dashboard)/crm/hall/_components/table-card.tsx`, `tables-view.tsx`, `seat-popover.tsx`, `table-finder.tsx`
- Modify: `hall-client.tsx`

**Interfaces:** Consumes `tableState`, `statusLabel`, `statusTone`, `fitsTable`, `reservationCommand("walk_in" | "seat" | "revert")`.

- [ ] **Step 1:** Карточка по прототипу: номер, название, `StatusBadge` справа; тело прижато к верху (одинаковая высота блока гостя во всех карточках); сидят — аватар с кольцом времени (обычное → amber за 15 мин → destructive после), имя + значки (постоянный, ДР, Face ID), «3 гостя · с 19:34», таймер и «ещё 1:45»/«+0:45 сверх брони»; свободен — «До 21:30» / «свободен 1 ч 15 мин» / «Весь вечер»; ждём/опаздывают — имя, «бронь на 20:05 · 4 гостя», «обычно опаздывает на 18 мин», кнопки «Пришли», «Позвонить». Нижняя строка «Дальше 22:00 · Марина, 2 гостя»; у свободного при наведении — «Посадить»/«Забронировать». Рамка amber/destructive при опоздании и «время вышло». Вместимость и приставка на карточке не показываются.
- [ ] **Step 2:** Окно «Посадить за стол N» (Popover у карточки): счётчик гостей (подсказка «больше вместимости»), необязательный поиск гостя (`searchGuests`), предупреждение о следующей брони, «Забронировать» / «Посадить». После — уведомление с «Отменить» (`revert`).
- [ ] **Step 3:** «Подобрать стол»: панель под шапкой (`ExpandPanel`): когда, гостей, на сколько, PlayStation, VIP; `fitsTable` подсвечивает/гасит карточки во всех видах.
- [ ] **Step 4:** Проверка в браузере по сценариям: посадка без брони, отмена посадки, «Пришли» у опоздавшего (тост «опоздание 12 мин записано»), часто опаздывающий гость.
- [ ] **Step 5: Commit** `git commit -m "Зал: карточки столов и посадка без брони"`.

### Task 8: Виды «Резервы» и «Таймлайн»

**Files:**
- Create: `src/app/(dashboard)/crm/hall/_components/reservations-view.tsx`, `timeline-view.tsx`

- [ ] **Step 1:** «Резервы» — `DataTable` с группами «Сейчас в зале / Ожидаем / Завершены и отмены»: время (+ «до»), гость (аватар, телефон при праве, визиты, «Часто опаздывает»), гостей, столы (коды + названия; несколько — через запятую), статус + таймер, откуда, пожелания, «Пришли». Липкая шапка и ширины по правилам таблиц.
- [ ] **Step 2:** «Таймлайн» — строки-столы по залам, 14:00–03:00 (по `day_start_hour`), линия «сейчас», плашки по статусу (бронь с несколькими столами — на каждом), переработка штриховкой; наведение по пустому месту — пунктирная заготовка «+ 21:30» (шаг 30 мин, только на свободном отрезке), клик — «Новая бронь» с этим столом и временем.
- [ ] **Step 3:** Проверка в браузере: бронь на два стола видна в обоих видах; бронь после полуночи — в правом конце таймлайна.
- [ ] **Step 4: Commit** `git commit -m "Зал: таблица резервов и таймлайн"`.

### Task 9: Новая бронь — четыре шага

**Files:**
- Create: `src/app/(dashboard)/crm/hall/_components/booking-drawer.tsx`, `booking-step-guest.tsx`, `booking-step-when.tsx`, `booking-step-tables.tsx`, `booking-step-details.tsx`, `src/components/shared/time-combobox.tsx` (выпадающий список с вводом: варианты + свободный ввод через `parse`)

**Interfaces:** Consumes `searchGuests`, `reservationCommand("create" | "details" | "deposit")`, `parseClock`, `parseDuration`, `fitsTable`, `depositFor`, `loadHallDay(date)` для другого дня.

- [ ] **Step 1:** `EditDrawer` с шагами «Гость → Когда → Стол → Детали» (пройденные кликабельны до создания брони), подзаголовок копит выбранное, кнопки «Продолжить» / «Назад».
- [ ] **Step 2: Гость** — поиск (имя, телефон, @логин; у найденного — опоздания, кальян, любимые столы); строка «Новый гость» в подсказках: имя обязательно, контакт необязателен (Телефон / Telegram / WhatsApp / Instagram).
- [ ] **Step 3: Когда** — неделя кнопками + «Другая» (календарь, точка на днях с бронями); «Придут в» и «Продолжительность» — `TimeCombobox` (шаг 30 мин; ввод «2310», «2,5»; время ухода внутри поля продолжительности); «Сколько гостей»; отдельно «Пожелания к столу» (PlayStation, VIP-комната). Никаких подсказок, сдвигающих блоки.
- [ ] **Step 4: Стол** — свободные на весь промежуток (`fitsTable`): любимый стол гостя и «по размеру» сверху, «дальше бронь в …»/«свободен до закрытия»; можно отметить несколько столов; если одного мало — предложение пар соседних по `sort_order`; неподходящие свёрнуты с причиной. «Забронировать стол N» вызывает `create`.
- [ ] **Step 5: Детали** — телефон (если нет), правила (постоянный или подтверждавший — «уже знаком»; иначе переключатель), машины (номера гостя + новый), кальян к приходу (миксы — заглушка «появятся с приложением Chilling» до этапа 2; «на выбор мастера»), депозит VIP (расчёт; «Изменить сумму» / «Без депозита» с причиной), откуда, пожелания. «Готово» → `details` (+ `deposit`), «Пропустить».
- [ ] **Step 6:** Проверка: новый гость без телефона → бронь создана; постоянный гость → шаг 2 сразу; бронь через 14 дней из календаря; пересечение, созданное в другой вкладке между шагами 3 и «Забронировать», → понятная ошибка, данные шага не теряются.
- [ ] **Step 7: Commit** `git commit -m "Зал: новая бронь в четыре шага"`.

### Task 10: Мини-карточка гостя и действия с бронью

**Files:**
- Create: `src/app/(dashboard)/crm/hall/_components/reservation-drawer.tsx`, `reservation-edit.tsx`
- Modify: `src/app/(dashboard)/crm/guests/guests-client.tsx` (открыть гостя по `?guest=<id>`)

**Interfaces:** Consumes `reservationCommand("seat" | "move" | "extend" | "finish" | "cancel" | "no_show" | "update" | "revert")`.

- [ ] **Step 1:** Панель «Просмотр» по прототипу: шапка (аватар, имя, `DrawerStatus`, телефон при праве, группа/скидка, ссылка «Карточка гостя ›» на `/crm/guests?guest=<id>` — экран гостей открывает панель гостя по этому параметру и убирает его из адреса, как палитра ⌘K); `DrawerSummary` — сидят (таймер + полоска) или время, столы, депозит (расчёт/итог/кто менял), откуда, машины, пожелания; метки; «Что важно знать» (заметка, метки предпочтений из анкеты); «Последние миксы» скрыт до этапа 2; история одной полосой (визиты, опоздания ~мин, неявки, отмены). Гость без брони — поиск, чтобы привязать визит.
- [ ] **Step 2:** Подвал: бронь — «Не пришли» (`ConfirmDialog`), «Изменить», «Пересадить», «Пришли»; сидят — «Пересадить», «Продлить» (+30/+60/своё; депозит пересчитывается), «Закрыть стол». «Изменить» открывает шаги 2–3 брони с текущими значениями.
- [ ] **Step 3:** Проверка в браузере: перенос брони не увеличивает «отмены» гостя; продление в следующую бронь — текст с именем и временем.
- [ ] **Step 4: Commit** `git commit -m "Зал: карточка брони и действия"`.

### Task 11: Журнал, справка, Quick Resto, проверка и PR

**Files:**
- Create: `src/lib/audit/crm-hall.tsx`, `docs/handbook/crm/hall.md`
- Modify: `src/lib/audit/format.tsx`, `src/lib/audit/modules.ts` (если раздел «Гости» ещё не знает префикс `crm.reservation`/`crm.venue_table`), `docs/handbook/crm/index.md`

- [ ] **Step 1:** Фразы журнала для всех кодов из Global Constraints («Хостес Аня посадила гостей за стол 4, опоздание 12 мин», «перенесла бронь …»).
- [ ] **Step 2:** Справка `hall.md` с точки зрения хостес: виды, статусы, посадка, бронь, перенос, депозит; без названий RPC и колонок.
- [ ] **Step 3:** Quick Resto: включить чтение гостей (правило расписания в «Настройках гостей») на локальном стенде и проверить, что гости появляются, а совпадающие по телефону с ручными не дублируются. На прод — отдельным шагом выкатки после мержа (миграции через SSH по memory `prod_migration_drift_122`, затем запуск чтения владельцем).
- [ ] **Step 4:** Полная проверка: `node --test --experimental-strip-types "src/**/*.test.mts"`, все SQL-тесты из Task 2–3, `pnpm exec tsc --noEmit`, `pnpm lint`; сценарии в браузере на 127.0.0.1 на широком экране и на телефоне (только просмотр).
- [ ] **Step 5:** Commit, push, PR в `main` с описанием и номерами миграций; дождаться зелёного CI, не мержить без команды Павла.
