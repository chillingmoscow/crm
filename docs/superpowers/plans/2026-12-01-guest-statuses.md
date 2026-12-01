# Гости, этап 2, часть 2: метрики и статусы гостей — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** у каждого гостя есть статус по его личному ритму («Новый», «Не вернулся», «Разовый»,
«Активный», «Ходит реже», «Остывает», «Пропал», «Вернулся»), он пересчитывается сам и виден в
списке гостей, карточке и «Резервах»; пороги владелец меняет в настройках гостей.

**Architecture:** хранимые метрики `private.crm_guest_metrics` (по гостю и заведению) считает одна
SQL-функция пересчёта по набору гостей или по всему заведению. Даты визитов — из гостевых чеков
(480, `crm_guest_check_owner`), чеков накоплений Quick Resto (467), резервов seated/finished и
«Последнего визита» Notion. Статус считает чистая SQL-функция от метрик и порогов. Пересчёт:
всего заведения раз в сутки (шаг cron вне ротации полос, только база) и гостей дня после
`crm_guest_checks_from_job`. Чтение — из таблицы метрик в списке, карточке и «Резервах».

**Tech Stack:** Postgres (SECURITY DEFINER, `set search_path=''`), Next.js server actions,
React 19 UI по `docs/design-system.md`, `node:test`, SQL-тесты.

**Spec:** `docs/superpowers/specs/2026-12-01-guest-portrait-from-checks-design.md` (разделы
«Визит», «Источники визитов», «Метрики и статусы», «Где ещё показывается»).

## Global Constraints

- Миграция `481_crm_guest_statuses.sql` (main заканчивается на 480; перепроверить в
  `origin/main` и открытых PR перед PR). `set search_path=''`; revoke/grant +
  `has_function_privilege` в конце; тексты ошибок по-русски; шапка с инструкцией наката
  (`supabase_admin`, stdin; `-1` — только если в файле нет своих begin/commit).
- `create or replace` — тело из последней версии: `crm_guest_list`, `crm_guest_detail`,
  `crm_guest_stats_many`, `crm_guest_configuration` — 475; `crm_guest_save_rules` — 431.
- Статусы и пороги — **по умолчанию** (значения спецификации):

  | Статус (код) | Условие (первое подошедшее сверху) |
  |---|---|
  | `new` «Новый» | `N = 1`, `d ≤ 30` |
  | `not_returned` «Не вернулся» | `N = 1`, `30 < d ≤ 180` |
  | `one_time` «Разовый» | `N = 1`, `d > 180` |
  | `lost` «Пропал» | `N ≥ 2`, `d > max(90, 4·I)` |
  | `cooling` «Остывает» | `N ≥ 2`, `d > max(14, 2·I)` |
  | `returned` «Вернулся» | последний перерыв (между двумя последними визитами) длиннее порога «Пропал» на тот момент, и `d ≤ 30` |
  | `slowing` «Ходит реже» | визитов за последние 90 дней ≤ 0,5 × визитов за предыдущие 90, и тех ≥ 4 |
  | `active` «Активный» | иначе |

  `N` — визитов всего (дата Notion, если она раньше первого нашего визита, добавляет 1), `d` —
  дней от последнего визита до сегодня (рабочие даты заведения), `I` — медиана перерывов между
  визитами за 12 месяцев (меньше двух перерывов — за всё время; один перерыв — он сам; нет — 0).
  Гость без визитов — статуса нет (null).
- Пороги хранятся в правилах гостей заведения (`crm_guest_rules.config`, ключ `statuses`):
  `{coolingFactor:2, coolingMinDays:14, lostFactor:4, lostMinDays:90, newDays:30,
  oneTimeDays:180, trendDays:90, trendRatio:0.5, trendMin:4, returnedDays:30}`; отсутствующий
  ключ = значение по умолчанию. Границы: множители 1–10, дни 1–730, `trendRatio` 0,1–0,9,
  `trendMin` 1–50.
- Цвета бейджей (`StatusBadge`, `src/components/ui/status-badge.tsx`): `new` — info,
  `not_returned` — warning, `one_time` — neutral, `active` — success, `slowing` — warning,
  `cooling` — warning, `lost` — danger, `returned` — accent.
- Видимость: статус видит каждый, кто видит гостя (решение R3 — факт визитов).
- Локальная база общая: без `pnpm db:reset`; SQL-тесты в `begin … rollback`; права — через
  `has_function_privilege`.
- UI — `docs/design-system.md`; действия — `actionResult`/`unwrapAction`; справка —
  `docs/handbook/crm/guests.md`, `hall.md`, `guests-help.tsx`, `hall-help.tsx`.

## Решения контролёра

- R1. Пороги — в правилах гостей **заведения** (а не аккаунта, как в спецификации): правила
  гостей уже по заведению, заведение на проде одно. Цена ошибки — перенос ключа на аккаунт позже.
- R2. `crm_guest_stats_many(p_account, p_guests)` не знает заведения: статус берётся по
  `public.get_active_venue_id()` (функция вызывается в сессии пользователя из «Резервов» и поиска).
- R3. Объединённые гости: строки метрик удалённого гостя не читаются (фильтр
  `merged_into is null`), оставшийся пересчитывается при следующем пересчёте; явная доводка —
  пересчёт обоих гостей в `crm_guest_merge` не нужен.

## Review Focus

1. Гость с одним визитом в Notion «2023» и одним нашим визитом вчера — не «Новый» (N = 2).
2. Редкий гость с интервалом 60 дней, не был 100 дней — «Остывает», а не «Пропал».
3. Гость, у которого чек и резерв в один день, — один визит, не два.
4. Смена порогов в настройках пересчитывает статусы сразу (а не через сутки).
5. Пересчёт всего заведения на ~6 тыс. гостей укладывается в 2 с.

---

### Task 1: Метрики, статусы, пересчёт (миграция 481, часть SQL-ядра)

**Files:**
- Create: `supabase/migrations/481_crm_guest_statuses.sql`
- Create: `supabase/tests/guest-statuses.sql`

**Interfaces:**
- Consumes: `private.crm_guest_check_owner(p_account, p_venue, p_guests)` (480),
  `private.crm_guest_qr_checks` / `crm_guest_links` (467/431), `public.reservations`,
  `private.crm_guest_origins.last_visit_at` (475), `private.crm_hall_clock`,
  `private.crm_business_date`.
- Produces:
  - `private.crm_guest_metrics(account_id, venue_id, guest_id, visits_total int,
    visits_12m int, visits_90d int, visits_prev_90d int, first_visit date, last_visit date,
    interval_days numeric null, last_gap_days int null, avg_check_12m numeric null,
    avg_check_90d numeric null, status text null, status_since date null, computed_at
    timestamptz, primary key(venue_id, guest_id))`;
  - `private.crm_guest_status_rules(p_venue uuid) returns jsonb` — пороги заведения с
    подставленными значениями по умолчанию;
  - `private.crm_guest_status(p_visits_total int, p_days int, p_interval numeric,
    p_last_gap int, p_v90 int, p_vprev90 int, p_rules jsonb) returns text` — чистая, `immutable`;
  - `public.crm_guest_metrics_refresh(p_venue uuid, p_guests uuid[] default null) returns
    integer` (service_role) — пересчитать заведение или набор гостей; `status_since` меняется
    только при смене статуса;
  - `public.crm_guest_metrics_due() returns uuid[]` (service_role) — заведения, у которых
    полный пересчёт был больше 20 часов назад или не был (живые заведения с гостями);
  - таблица `private.crm_guest_metrics_runs(venue_id, refreshed_at)`.

- [ ] **Step 1: SQL-тест (RED)** `supabase/tests/guest-statuses.sql` (begin…rollback):
  - `crm_guest_status` по каждой строке таблицы статусов (8 случаев) + граничные: `d = 30` при
    `N = 1` → `new`; `I = 60, d = 100` → `cooling`; `I = 7, d = 95` → `lost`; `p_rules` с
    `coolingMinDays: 30`, `I = 7`, `d = 20` → `active`;
  - пересчёт на фикстуре (гость с чеком 480 по карте и резервом в тот же день → `visits_total =
    1`; гость с датой Notion раньше нашего визита → `visits_total = 2`, не `new`);
  - `status_since` не меняется при повторном пересчёте без изменений;
  - `crm_guest_metrics_due` отдаёт заведение до пересчёта и не отдаёт после;
  - права: у `authenticated` нет EXECUTE ни на одну новую функцию.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** миграция (таблицы — RLS, revoke от всех ролей; функции из Interfaces;
  средний чек — по визитам с чеками 480, сумма чеков дня).
- [ ] **Step 4:** накатить локально, тест PASS; `guest-checks.sql`, `guest-list-review.sql` — PASS;
  замер `crm_guest_metrics_refresh` на ~6 тыс. синтетических гостей в откатываемой транзакции
  — записать в отчёт (цель ≤ 2 с).
- [ ] **Step 5: Commit** — `"Гости: метрики и статусы — ядро (481)"`.

### Task 2: Статус в чтении: список, карточка, «Резервы», правила (миграция 481, продолжение)

**Files:**
- Modify: `supabase/migrations/481_crm_guest_statuses.sql`
- Modify: `supabase/tests/guest-statuses.sql`

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - `crm_guest_list(...)` — новый параметр `p_status text[] default null` (фильтр), в строке
    `status`, `statusSince`; сортировка `p_sort = 'status'` не нужна;
  - `crm_guest_detail` — `status`, `statusSince`, `intervalDays`, `visits12m`;
  - `crm_guest_stats_many` — в `stats` ключ `status` (по `get_active_venue_id()`, R2);
  - `crm_guest_save_rules` — принимает ключ `statuses` (объект с ключами и границами из Global
    Constraints, необязательный); после сохранения вызывает пересчёт заведения;
  - `crm_guest_configuration` — отдаёт `statusRules` (пороги с подставленными значениями по
    умолчанию).
- [ ] **Step 1: тест (RED)** в `guest-statuses.sql`: фильтр `p_status => '{cooling}'` отдаёт только
  остывающих; строка списка и карточка содержат `status`; `crm_guest_save_rules` с
  `statuses.coolingMinDays = 30` меняет статус гостя из примера Task 1 без отдельного
  пересчёта; неверное значение (`coolingFactor: 0`) — ошибка по-русски «Проверьте пороги
  статусов гостей».
- [ ] **Step 2:** FAIL. **Step 3:** реализация (тела — из последних версий). **Step 4:** PASS
  + `guest-list-review.sql`, `guest-merge.sql`.
- [ ] **Step 5: Commit** — `"Гости: статус в списке, карточке и «Резервах», пороги в правилах (481)"`.

### Task 3: Пересчёт в обработчике

**Files:**
- Create: `src/lib/guests/metrics.ts` (+ `metrics.test.mts` при наличии чистой логики)
- Modify: `src/app/api/cron/sales-shifts/route.ts`, `src/lib/sales/sync.ts`,
  `scripts/sales-worker.mjs`, `docs/sales-shifts.md`

**Interfaces:**
- Consumes: `crm_guest_metrics_due`, `crm_guest_metrics_refresh` (Task 1).
- Produces: `export async function refreshDueGuestMetrics(): Promise<{venues: number; guests:
  number; error?: string}>`; поле тика `guestMetricsVenues`.
- [ ] Шаг в `route.ts` до выбора полосы (только база, вне ротации, как ручное чтение гостей): одно
  заведение за тик из `crm_guest_metrics_due`; ошибка — в лог, тик не падает.
- [ ] В `sync.ts` после успешного `crm_guest_checks_from_job` — пересчёт гостей этого дня
  (`p_guests` = гости чеков дня через `crm_guest_check_owner`; ошибка не ломает продажи).
- [ ] Тест чистой части (если есть), `tsc`, `lint`; `docs/sales-shifts.md` — абзац о пересчёте.
- [ ] **Commit** — `"Гости: пересчёт статусов в обработчике"`.

### Task 4: Интерфейс: статус в списке, карточке и «Резервах»; пороги в настройках; справка

**Files:**
- Create: `src/lib/guests/status.ts` (коды, подписи, тона; `+ status.test.mts`)
- Modify: `src/lib/guests/types.ts`, `src/app/(dashboard)/crm/guests/actions.ts`,
  `guests-client.tsx`, `_components/guest-rules-form.tsx`, страница гостя (шапка/сводка),
  компоненты «Резервов» (`booking-step-guest.tsx`, `seat-popover.tsx`, панель резерва),
  `src/lib/hall/map.ts`; справка `docs/handbook/crm/guests.md`, `hall.md`, `guests-help.tsx`,
  `hall-help.tsx`
- [ ] `status.ts`: `GUEST_STATUSES` — коды из Global Constraints, подписи по-русски, тоны;
  тест: у каждого кода есть подпись и тон.
- [ ] Список: столбец «Статус» (бейдж), фильтр «Статус» (несколько значений, `TableFilterChip`).
- [ ] Карточка: бейдж статуса рядом с именем (в muted-строке, как бейджи страниц с вкладками);
  в сводке — «Обычно раз в N дней» (если есть интервал).
- [ ] «Резервы»: бейдж статуса, кроме `active` и `one_time`, в строке поиска гостя, окне посадки
  и панели резерва.
- [ ] Настройки гостей: раздел «Статусы гостей» — поля порогов (`IntegerField`, дробное
  `trendRatio` — как процент 10–90) с пояснением каждого статуса одной строкой.
- [ ] Справка: что значит каждый статус, что пороги личные, где настраиваются.
- [ ] `tsc`, `lint`, тесты; проверка в браузере (локальный стенд).
- [ ] **Commit** — `"Гости: статусы в интерфейсе и настройках, справка"`.
