# Гости, этап 2, часть 1: гостевые чеки — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** чеки заведения лежат у нас с позициями, столом и временем, и каждый чек знает своего
гостя (по карте или по резерву) — основа для статусов, портрета и «Кого вернуть» (части 2–4).

**Architecture:** таблица `private.crm_guest_checks`; новые дни пишет синхронизация продаж после
публикации дня (из уже сохранённых `sales_sync_receipts`, в детали чека добавляются стол и время);
история переносится миграцией из `sales_sync_receipts`, а стол и время для неё дочитываются
третьим шагом полосы 11. Гость чека **не хранится**, а выводится при чтении: по карте — через
`crm_guest_links` (объединение гостей и новые связи учитываются сами), без карты — через
сохранённый `reservation_id` (резерв переносится при объединении сам).

**Tech Stack:** Postgres (self-hosted Supabase, SECURITY DEFINER RPC), Next.js server code
(`src/lib/sales`, `src/lib/guests`), `node:test`, SQL-тесты `supabase/tests/*.sql`.

**Spec:** `docs/superpowers/specs/2026-12-01-guest-portrait-from-checks-design.md` (разделы
«Данные», «Гостевые чеки», «Визит», «Источники визитов»).

## Global Constraints

- Миграция `480_crm_guest_checks.sql` (main заканчивается на 479; перепроверить номер в
  `origin/main` и открытых PR перед PR). `set search_path=''`; revoke от `public, anon,
  authenticated` (и `service_role` для `private.*`), grant `service_role` сервисным RPC; проверка
  `has_function_privilege` в конце миграции; тексты ошибок — по-русски; своих `begin/commit` —
  как у соседних миграций гостей (475), шапка с инструкцией наката на прод.
- Тенантность (`docs/CONVENTIONS.md`): `account_id`, композитный FK на `public.venues(account_id,id)`.
- Quick Resto — только чтение; 429 → общая пауза подключения (как в `src/lib/guests/qr-stats.ts`).
- Новую полосу обработчика не заводить; шаг — внутри полосы 11.
- Локальная база общая: без `pnpm db:reset`; SQL-тесты в `begin … rollback`; права — через
  `has_function_privilege`, отозванную функцию под `set local role` не вызывать.
- Сбой записи гостевых чеков **не должен** ломать синхронизацию продаж.

## Решения контролёра (уточняют спецификацию)

- R1. Вместо колонок `guest_id`/`link_kind` хранится `reservation_id` (привязка по столу);
  гость по карте выводится из `crm_guest_links` при чтении. Так объединение гостей и новые связи
  с картой не требуют доводки (спецификация оставляет механизм строителю).
- R2. `crm_guest_seen` не меняется: чек, привязанный по столу, всегда лежит в рабочий день
  резерва seated/finished, который правило уже учитывает (цель 5 спецификации выполняется сама).
- R3. Сотрудник: `qr_id` ∈ `staff_ids` задачи дня (`sales_sync_jobs.payload->'staff_ids'`) или
  название стола `Staff` (без учёта регистра).
- R4. Не визит: `deleted` или `returned` в `order_data`/`detail_data` — такие чеки не хранятся.

## Review Focus

1. День синхронизирован дважды (повтор задачи) — чеки не задваиваются, остаётся последняя версия.
2. Два резерва разных гостей на одном столе в один вечер (пересадка, смена гостей) — чек
   привязывается только к тому, чей интервал пересекается, а при двух пересечениях — ни к кому.
3. В Quick Resto `tableOrderCreateTime`/`createDate` пришли числом (мс) или строкой ISO, стола
   нет (доставка/«на вынос») — разбор не падает, чек хранится без стола.
4. Дочитывание истории упёрлось в 429 — общая пауза ставится, прогресс не теряется, следующий
   ход продолжает с того же места.
5. Объединение гостей после привязки — чек виден у оставшегося гостя без пересчёта.

---

### Task 1: Таблица гостевых чеков, перенос истории, привязка (миграция 480)

**Files:**
- Create: `supabase/migrations/480_crm_guest_checks.sql`
- Create: `supabase/tests/guest-checks.sql`

**Interfaces:**
- Produces:
  - `private.crm_guest_checks(account_id uuid, venue_id uuid, order_id bigint, business_date date,
    opened_at timestamptz null, closed_at timestamptz null, qr_table_id bigint null,
    table_title text null, qr_id bigint null, total numeric, lines jsonb, staff boolean,
    reservation_id uuid null, times_read_at timestamptz null, updated_at timestamptz,
    primary key(venue_id, order_id))`; `lines` — массив `{productId: bigint, quantity: numeric,
    amount: numeric, kind: 'dish'|'modifier'|'other'|null}`.
  - `public.crm_guest_checks_from_job(p_job uuid) returns integer` (service_role) — upsert чеков
    опубликованной задачи продаж + привязка по столу за её рабочий день; число записанных.
  - `public.crm_guest_checks_link(p_venue uuid, p_from date, p_to date) returns integer`
    (service_role) — привязка по столу непривязанных чеков без карты в диапазоне; число новых
    привязок.
  - `public.crm_guest_check_times_next(p_venue uuid, p_limit integer) returns bigint[]`
    (service_role) — до `p_limit` (≤ 200) `order_id` без стола и времени (`times_read_at is null`):
    сначала чеки с картой не сотрудника, от новых к старым, затем чеки дней, в которые у заведения
    были резервы seated/finished.
  - `public.crm_guest_check_times_save(p_venue uuid, p_rows jsonb) returns integer` (service_role)
    — `p_rows`: `[{orderId, openedAt|null, closedAt|null, tableId|null, tableTitle|null}]`;
    пишет время/стол, ставит `times_read_at = now()` (и для чеков, у которых Quick Resto не отдал
    ничего), пересчитывает `staff` по `tableTitle`, затем привязку по столу за затронутые дни.
  - `private.crm_guest_check_owner(p_account uuid, p_venue uuid)` — `returns table(order_id
    bigint, guest_id uuid, link text)`: гость каждого не служебного чека заведения
    (`link` = `card` через `crm_guest_links` по `(venue_id, qr_id)`, иначе `table` через
    `reservations.guest_id`). Части 2–4 читают чеки гостя только через неё.

- [ ] **Step 1: SQL-тест (RED)** в `supabase/tests/guest-checks.sql` (`begin … rollback`, фикстуры
  — заведение, гость, связь с картой `qr_id = 501`, задача продаж с двумя чеками в
  `sales_sync_receipts`): проверки PASS/FAIL текстом, как в `guest-list-review.sql`:
  - `crm_guest_checks_from_job` записывает 2 строки, повторный вызов (и вызов для повторной
    задачи того же дня) — по-прежнему 2 строки с данными последней задачи;
  - чек с `returned = true` не записывается; чек с `qr_id` из `staff_ids` — `staff = true` и не
    попадает в `crm_guest_check_owner`;
  - чек с картой 501 → `crm_guest_check_owner` отдаёт гостя с `link = 'card'`; после
    `crm_guest_merge` этого гостя в другого — отдаёт оставшегося;
  - чек без карты, стол QR 7 (`venue_tables.quickresto_table_id = 7`), резерв seated на этот стол с
    пересекающимся интервалом → `link = 'table'`; второй резерв другого гостя на тот же стол с
    пересечением → чек не привязан;
  - `crm_guest_check_times_next` отдаёт сначала чек с картой; `crm_guest_check_times_save` с
    `openedAt` как ISO-строкой пишет время и `times_read_at`, с пустой строкой ответа — только
    `times_read_at`;
  - права: `has_function_privilege('authenticated', …, 'execute')` = false у всех новых функций,
    `service_role` = true у `public.*`.
- [ ] **Step 2:** прогнать тест на локальной базе — FAIL (функций нет).
- [ ] **Step 3: миграция 480** — таблица (RLS включён, revoke от всех ролей, индексы:
  `(account_id, venue_id, business_date)`, `(venue_id, qr_id) where qr_id is not null`,
  `(reservation_id) where reservation_id is not null`, `(venue_id, times_read_at) where
  times_read_at is null`); функции из Interfaces; **перенос истории** в конце миграции: из
  `sales_sync_receipts` + `sales_sync_jobs` (последняя задача на `(venue_id, order_id)`), сотрудники
  — по `payload->'staff_ids'` своей задачи, без `deleted`/`returned`, `opened_at/closed_at/стол` —
  null; ON CONFLICT DO NOTHING. Привязка по столу — пересечение `[opened_at, closed_at]` с
  `[coalesce(rt.since, lower(rt.period)), coalesce(rt.released_at, upper(rt.period))]` у
  `reservation_tables` резервов в `('seated','finished')` и `not voided`, стол — через
  `venue_tables.quickresto_table_id`; ровно один резерв — пишем, иначе null.
- [ ] **Step 4:** накатить 480 на локальную базу (`psql`, транзакция), прогнать
  `guest-checks.sql` — все PASS; плюс `guest-merge.sql`, `guest-list-review.sql` — PASS.
- [ ] **Step 5: Commit** — `git commit -m "Гости: гостевые чеки — таблица, перенос истории, привязка (480)"`.

### Task 2: Стол и время в деталях чека; запись чеков после публикации дня

**Files:**
- Modify: `src/lib/sales/calculate.ts` (`OrderDetail`, `normalizeDetail`)
- Modify: `src/lib/sales/sync.ts` (после `sales_commit_job`)
- Test: `src/lib/sales/calculate.test.mts`

**Interfaces:**
- Consumes: `public.crm_guest_checks_from_job(p_job uuid)` (Task 1).
- Produces: `OrderDetail` с необязательными полями `table_id?: number | null`,
  `table_title?: string | null`, `opened_at?: string | null`, `closed_at?: string | null`
  (ISO); `export function qrTime(value: unknown): string | null` в `src/lib/sales/calculate.ts`
  (мс-число или строка ISO → ISO; иначе null).

- [ ] **Step 1: тесты (RED)** в `calculate.test.mts`:
  - `normalizeDetail` с `table: {id: 7, title: "5"}`, `tableOrderCreateTime: 1764612000000`,
    `createDate: "2025-12-01T21:10:00.000Z"` → `table_id: 7`, `table_title: "5"`,
    `opened_at: "2025-12-01T18:00:00.000Z"`, `closed_at: "2025-12-01T21:10:00.000Z"`;
  - без `table` и времён → поля `null`, остальное как раньше (существующие тесты не меняются);
  - `qrTime("abc")`, `qrTime(true)` → `null`.
- [ ] **Step 2:** `node --test --experimental-strip-types src/lib/sales/calculate.test.mts` — FAIL.
- [ ] **Step 3:** дополнить `normalizeDetail`; в `sync.ts` после успешного `sales_commit_job`
  вызвать `crm_guest_checks_from_job` в `try/catch`: ошибка — `console.error("[guest-checks] …")`,
  задача продаж остаётся успешной.
- [ ] **Step 4:** тесты PASS; `pnpm exec tsc --noEmit`, `pnpm lint` — чисто.
- [ ] **Step 5: Commit** — `"Продажи: стол и время в деталях чека; гостевые чеки после публикации дня"`.

### Task 3: Дочитывание стола и времени истории (полоса 11, третий шаг)

**Files:**
- Create: `src/lib/guests/check-times.ts`, `src/lib/guests/check-times.test.mts`
- Modify: `src/lib/guests/qr-stats.ts` (`processGuestQrStats`, счётчики `GuestQrStatsTurn`)
- Modify: `src/app/api/cron/sales-shifts/route.ts`, `scripts/sales-worker.mjs` (поле в ответе тика
  и строка лога), `docs/sales-shifts.md` (абзац о полосе 11)

**Interfaces:**
- Consumes: `crm_guest_check_times_next`, `crm_guest_check_times_save` (Task 1); `qrTime` (Task 2);
  `source.detail(id)` из `src/lib/sales/quickresto.ts`.
- Produces: `export function parseCheckTimes(orderId: number, raw: unknown): {orderId: number;
  openedAt: string | null; closedAt: string | null; tableId: number | null; tableTitle: string |
  null}`; `export async function readCheckTimes(db, source, venue, deadline, counts):
  Promise<void>`; в `GuestQrStatsTurn` — `checkTimes: number`.

- [ ] **Step 1: тесты (RED)** `check-times.test.mts`: `parseCheckTimes` на полном чеке (стол и оба
  времени), на чеке без стола, на `null` (Quick Resto не отдал чек — `missingOk`) → все поля
  `null`, на чужом `id` в ответе → исключение «Детали относятся к другому чеку».
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** `readCheckTimes`: пока до `deadline` остаётся запас (как `CARD_ROOM_MS` у дат
  регистрации) — взять пачку `crm_guest_check_times_next(venue, 50)`, прочитать чеки по одному,
  сохранить пачкой `crm_guest_check_times_save`; 429 — пробросить (общая пауза в
  `processGuestQrStats`), прочитанное до него — сохранить. Шаг — после дат регистрации, только
  если паузы нет. `idle`-условие хода учитывает `checkTimes`.
- [ ] **Step 4:** тесты PASS; `tsc`, `lint`; `docs/sales-shifts.md` — третий шаг полосы 11
  (порядок шагов, приоритет чеков с картой, бюджет, пауза).
- [ ] **Step 5: Commit** — `"Гости: дочитывание стола и времени чеков истории (полоса 11)"`.

### Task 4: Справка и проверка на копии данных

**Files:**
- Modify: `docs/handbook/crm/guests.md` (раздел о Quick Resto: чеки гостей собираются для
  портрета; привязка по карте и по резерву; неоднозначные чеки не привязываются)

- [ ] **Step 1:** справка — 3–4 фразы с точки зрения пользователя (без имён таблиц).
- [ ] **Step 2:** локально: накатить 480 на базу с перенесённой историей (если локально нет
  `sales_sync_receipts` — фикстура из теста), убедиться, что `crm_guest_check_owner` на 5 тыс.
  чеков отрабатывает < 200 мс (`explain analyze`), записать цифру в отчёт.
- [ ] **Step 3: Commit** — `"Гости: справка о чеках гостей"`.

### После финального ревью (01.12.2026): отложено

- **Точность привязки по столу (M10) — часть 2, после замера на копии.** Сейчас чек привязывается
  к резерву при любом пересечении времени. Если хостес завершает резерв с опозданием, гость,
  севший за тот же стол раньше «Завершить», может получить чек гостя резерва. Варианты:
  требовать, чтобы пересечение покрывало заметную долю чека (например ≥ 50 % длительности),
  или чтобы `opened_at` лежал в интервале стола с допуском. Решать по замеру на копии прода.
- **Список бэк-офиса `orderinfoweb/select` (M8)** — не проверялся (решение контроллера): чтение
  по одному укладывается в квоту за несколько дней; если список отдаёт стол и время, проход
  истории можно сократить с дней до часов.
- **Типы базы (M15)** — не регенерированы: новые RPC зовутся через нетипизированный клиент, как
  остальной код гостей; всплывут при следующем `pnpm regen:types`.
