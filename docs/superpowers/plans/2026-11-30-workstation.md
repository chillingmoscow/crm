# Рабочая станция заведения (этап 0а) — план реализации

> **Для исполнителя-агента:** ОБЯЗАТЕЛЬНЫЙ ПОД-НАВЫК: superpowers:subagent-driven-development (рекомендуется) или superpowers:executing-plans. Шаги — чекбоксы (`- [ ]`).

**Цель:** компьютер у стойки становится рабочей станцией заведения; рабочие права (брони, «Зал», гости, лояльность) у ограниченной роли действуют только в сессии этой станции; вход на станции — по ПИНу.

**Архитектура:** личный вход сотрудника, привязанный к станции (подход А дизайна). Сервер по ПИНу открывает обычную сессию Supabase от имени сотрудника и записывает её `session_id` (подписанный claim JWT) в `private.workstation_sessions`. Правило «рабочее право — только на станции» встроено в `has_permission` / `list_my_permissions` / `has_venue_permission` / `get_active_*` / `private.pgrst_pre_request`, поэтому существующие политики и RPC по `crm.*` начинают его соблюдать без переписывания. Ключ станции — случайный секрет в `httpOnly`-cookie, в базе только его sha256; все операции со станцией без входа идут через серверные маршруты и service-role RPC.

**Стек:** Next.js 15 (App Router, server actions, route handlers), Supabase (Postgres RLS, GoTrue admin API, `@supabase/ssr`), shadcn/ui, `node:test`.

**Дизайн:** [`docs/superpowers/specs/2026-11-28-workstation-design.md`](../specs/2026-11-28-workstation-design.md) — читать целиком до начала; план ссылается на его пункты как «дизайн §N».

**Вне этого плана:** этап 0б (скрытые учётные записи подменных, их ПИН и «Зал» по графику) и сам экран/учёт **открытия смены** — у открытия смены пока нет дизайна. На экране станции место под кнопку «Открыть смену» оставляем, но кнопку не выводим (см. Задачу 6). Следующий шаг после этого плана — брейншторм дизайна открытия смены.

## Общие ограничения

- Номер миграций — `ls supabase/migrations | tail -1` и `git ls-tree --name-only origin/main supabase/migrations/ | tail -1` в момент реализации; ниже условно `NNN` (первая) и `NNN+1` (вторая). На 30.11.2026 последняя — `438_payroll_lateness_tiers.sql`.
- Каждая `create or replace function` — с `set search_path = public, pg_catalog` (или `''` с полными именами, как в 292/432). Ветка `else` у трёх helper-функций 237 сохраняет прежнюю семантику плюс новое правило.
- Новые функции для сервера — `revoke all … from public, anon, authenticated`, `grant execute … to service_role`; миграция проверяет права через `has_function_privilege` и `raise exception` (образцы — 360, 361).
- `auth.uid()` / `auth.jwt()` в политиках и горячих функциях — `(select auth.uid())`, `(select auth.jwt() ->> 'session_id')`.
- Тексты `raise exception` — по-русски. Действия из браузера — через `actionResult(fn, "<fallback>")` + `unwrapAction`.
- Журнал: коды `org.workstation.<глагол>`, пишет только сервер (insert в SECURITY DEFINER-функции). Человек в журнале — сотрудник/подтверждающий, не станция.
- Рабочие права (стартовый список, дизайн §1): `crm.view_reservations`, `crm.manage_reservations`, `crm.cancel_reservation`, `crm.view_guests`, `crm.view_guest_details`, `crm.manage_guests`, `crm.view_loyalty`, `crm.manage_loyalty`, `crm.adjust_loyalty_balance`.
- Граница рабочего дня — `private.crm_hall_clock(venue)` / `private.crm_venue_today(venue)` (431), не своя.
- Константы: запрос «сделать станцией» живёт 10 минут, код — 4 цифры; ПИН: 5 неверных подряд → блокировка ввода на 5 минут; смена ключа — при входе по ПИНу и раз в 15 минут; cookie ключа — 400 дней, продлевается при использовании; опрос подтверждения — раз в 3 секунды; heartbeat станции — раз в 60 секунд.
- UI — по `docs/design-system.md`: подтверждения только `ConfirmDialog`/`useConfirm`, бейджи статуса — `bg-{c}-500/10 text-{c}-700 dark:text-{c}-400`, вкладки карточки — как существующие `TabsTrigger` карточки заведения.
- Проверки перед push: `pnpm exec tsc --noEmit`, `pnpm lint`, новые `*.test.mts`, SQL-тесты против `pnpm db:reset` (локальная база общая с другими сессиями — перед прогоном убедиться, что миграции свои применены). Проверка в браузере — на `127.0.0.1`, не `localhost`.

## Фокус ревью

1. **Хостес переключила заведение у себя на телефоне**, пока на станции открыт её вход — на станции остаются «Зал» и права заведения станции (`get_active_venue_id` берёт заведение из сессии станции). Тест — Задача 1, `ws_venue_override`.
2. **Потерянный ответ со сменой ключа** (Next шлёт параллельные запросы; один ушёл со старым ключом) — станция не блокируется; блокируется только при старом ключе *после* использования нового. Тест — Задача 2, `key_rotation_lost_response` и `key_reuse_blocks`.
3. **Рабочий день закончился, а вход на станции не закрыли** — со следующего рабочего дня у сессии нет прав станции, браузер станции возвращается к экрану ПИНа, а не остаётся «обычным» входом хостес. Тест — Задача 1, `ws_session_expires_next_business_day`; Задача 6, редирект.
4. **Ограниченная роль с телефона**: уведомления о гостях, журнал `crm.*`, поиск в палитре, фото гостя, `has_venue_permission(…,'crm.*')` — всё закрыто; при этом её нерабочие права (график, зарплата) работают. Тест — Задача 1, `restricted_off_station`.
5. **Обладатель ограниченной роли пытается обойти ограничение**: подтвердить станцию, включить/выключить переключатель роли, сменить роль себе или ограниченному коллеге — отказ в базе. Тест — Задача 1, `restricted_cannot_unrestrict` и Задача 2, `restricted_cannot_approve`.

---

### Задача 1: Правило «рабочее право — только на станции» в базе

**Файлы:**
- Создать: `supabase/migrations/NNN_workstation_permissions.sql`
- Создать: `supabase/tests/workstation-permissions.sql` (формат — как `supabase/tests/hall-reservations.sql`: `begin … rollback`, `pg_temp.fails`)
- Изменить: `src/types/database.ts` (точечно: `permissions.station_only`, `roles.station_only`, новые RPC — не полный regen, см. CLAUDE.md)

**Интерфейсы:**
- Производит (схема):
  - `public.permissions.station_only boolean not null default false` — `true` для 9 рабочих кодов из «Общих ограничений».
  - `public.roles.station_only boolean not null default false`; `check` через триггер: у роли с `code = 'owner'` нельзя `true`. `revoke update (station_only) on public.roles from authenticated` — меняется только через RPC ниже.
  - `private.workstations(id uuid pk, account_id uuid not null, venue_id uuid not null, name text not null check (length(trim(name)) between 1 and 60), status text not null check (status in ('active','revoked','blocked')) default 'active', approved_by uuid, approved_at timestamptz, key_hash text, prev_key_hash text, new_key_seen boolean not null default true, key_rotated_at timestamptz, last_seen_at timestamptz, last_ip text, pin_failures integer not null default 0, pin_locked_until timestamptz, closed_by uuid, closed_at timestamptz, close_reason text, created_at timestamptz not null default now(), unique (account_id, id), foreign key (account_id, venue_id) → venues(account_id, id) on delete cascade)` — при отсутствии композитного уникального ключа у `venues` использовать `venue_id → venues(id) on delete cascade` + `account_id → accounts(id)`, проверить по `\d venues`. Отзыв — жёсткий статус, а не `archived_at`: запись остаётся для журнала, восстановления нет (дизайн §2: «вернуть — зарегистрировать заново»).
  - `private.workstation_sessions(session_id uuid pk, account_id uuid not null, venue_id uuid not null, workstation_id uuid not null references private.workstations on delete cascade, user_id uuid not null references public.profiles(id) on delete cascade, business_date date not null, opened_at timestamptz not null default now(), closed_at timestamptz, close_reason text check (close_reason in ('manual','replaced','day_end','revoked','blocked','foreign_browser','session_lost')))`; индекс `(workstation_id) where closed_at is null`.
  - `private.ws_context(out station uuid, out venue uuid, out account uuid, out business_date date)` — для `(select auth.jwt() ->> 'session_id')`: запись не закрыта, станция `active`, заведение не в архиве, `business_date = private.crm_venue_today(venue)`. Иначе все поля `null`. В ветке кэша читает GUC `app.ws_station`, `app.ws_venue`, `app.ws_account`, `app.ws_date` (выставляет `pgrst_pre_request`).
  - `private.ws_role_restricted(u uuid, v uuid) returns boolean` — у `u` активная (`status='active'`, `fired_at is null`) роль в `v` с `roles.station_only`.
  - `private.ws_perm(u uuid, v uuid, code text) returns boolean` — само правило (ниже).
  - `private.ws_perm_raw(u uuid, v uuid, code text) returns boolean` — «есть ли право вообще»: права роли ∪ рабочие права ролей опубликованных смен сегодня, без учёта станции. Для текстов отказа.
- Производит (RPC):
  - `public.role_set_station_only(p_role uuid, p_value boolean) returns void` — `authenticated`; требует `people.manage_roles`; отказ «Владельцу нельзя ограничить вход» для `owner`; отказ «Ограниченная роль не может менять это ограничение», если `private.ws_role_restricted(auth.uid(), get_active_venue_id())`; пишет `org.role.station_only_changed` в журнал. (Проверить префикс: если события ролей пишутся с префиксом `people.role.*` — использовать его, см. `src/lib/audit/modules.ts`.)

Правило `private.ws_perm(u, v, code)` (дизайн §1, §3 «широкие права», §4):

```
ctx := private.ws_context()
own   := права ролей u в v (rp.granted), p = code
shift := code — рабочее право (permissions.station_only) И есть schedule_shifts
         published, user_id=u, venue_id=v, role_id=R,
         private.crm_business_date(starts_at, tz, day_start) = ctx.business_date,
         и у R это право granted
if ctx.station is not null:                       -- сессия станции
    if v <> ctx.venue: return false               -- строго одно заведение
    if ws_role_restricted(u, v): return own or shift
    else:                         return shift     -- широкие права по ПИНу не открываются
else:                                             -- обычная сессия
    return own and (not permissions.station_only(code) or not ws_role_restricted(u, v))
```

Шаги:

- [ ] **Шаг 1: Написать падающий SQL-тест** `supabase/tests/workstation-permissions.sql`. Фикстура: аккаунт, заведения `va`, `vb`; роли `hostess` (`station_only=true`, права `crm.view_reservations`, `crm.view_guests`, `schedule.view`), `hookah` (без `crm.*`, `station_only=false`), `director` (`crm.*`, `org.manage_venues`, `station_only=false`); пользователи `uh` (hostess в `va` и `vb`), `uk` (hookah в `va`), `ud` (director). Хелпер `pg_temp.as(u, session uuid)` ставит `request.jwt.claims = jsonb_build_object('sub',u,'session_id',session)::text` и `app.ctx_ready='0'`. Кейсы (каждый — `assert`/`raise exception` при несовпадении):
  - `restricted_off_station`: `as(uh, random)` → `has_permission('crm.view_reservations') = false`, `has_permission('schedule.view') = true`, `'crm.view_guests' <> all(list_my_permissions())`, `has_venue_permission(va,'crm.view_guests') = false`, `crm_guest_notification_visible(va) = false` (при наличии уведомления — `select count(*) from notifications where type like 'crm.guest.%'` = 0), `select count(*) from audit_logs where action_code like 'crm.%'` = 0 даже при выданном `org.view_audit`; `public.crm_hall_day(va, null)` падает с «Только с рабочей станции заведения».
  - `restricted_on_station`: вставить станцию `va` и `workstation_sessions(session_id=S, user=uh, business_date=crm_venue_today(va))`; `as(uh, S)` → `has_permission('crm.view_reservations') = true`, `has_permission('schedule.view') = true`.
  - `ws_venue_override`: `update profiles set active_venue_id = vb where id = uh`; `as(uh, S)` → `get_active_venue_id() = va`, `get_active_account_id()` = аккаунт `va`; `has_venue_permission(vb,'crm.view_reservations') = false`.
  - `ws_session_expires_next_business_day`: та же сессия с `business_date = crm_venue_today(va) - 1` → `has_permission('crm.view_reservations') = false`, `(private.ws_context()).station is null`.
  - `ws_closed_or_revoked`: `closed_at = now()` → `false`; отдельно `workstations.status='revoked'` → `false`; `'blocked'` → `false`.
  - `shift_grants_station_perms_only`: смена `uk` в роли `hostess`, опубликована, сегодня по рабочему дню `va`; сессия станции `uk` → `has_permission('crm.view_reservations') = true`, `has_permission('schedule.view')` = право `hookah` → `false` (широкие права в сессии ПИНа не открываются); без сессии станции → `crm.view_reservations = false`. Неопубликованная смена — `false`. Смена вчерашнего рабочего дня — `false`.
  - `director_unaffected`: `as(ud, random)` → `crm.view_guests = true`.
  - `restricted_cannot_unrestrict`: `as(uh, random)` с выданным `people.manage_roles` → `role_set_station_only(hostess,false)` падает «Ограниченная роль не может менять это ограничение»; `as(ud)` → `role_set_station_only(<owner role>, true)` падает «Владельцу нельзя ограничить вход»; прямой `update roles set station_only=false` от `authenticated` — permission denied (проверять через `has_column_privilege('authenticated','public.roles','station_only','UPDATE') = false`, не вызовом под ролью — segfault локального образа, CLAUDE.md).
  - `restricted_cannot_change_restricted_roles`: `uh` с `people.manage_staff` (тот код, которым меняют роль сотрудника; найти по `src/app/(dashboard)/people/staff/[userId]/save-actions.ts`) меняет `user_venue_roles.role_id` себе или другому сотруднику с ограниченной ролью, или назначает ограниченную роль → отказ «Ограниченная роль не может менять роли с ограничением по станции» (триггер `before insert or update of role_id on user_venue_roles`).
  - `pre_request_cache_matches`: `perform private.pgrst_pre_request()` под `as(uh,S)` и под `as(uh,random)` → результаты `has_permission`/`get_active_venue_id` те же, что без кэша.
- [ ] **Шаг 2: Убедиться, что тест падает**
  Run: `pnpm db:reset && psql "$(pnpm -s supabase status -o env | grep DB_URL | cut -d= -f2- | tr -d '\"')" -v ON_ERROR_STOP=1 -f supabase/tests/workstation-permissions.sql`
  Expected: ошибка `column "station_only" … does not exist`.
- [ ] **Шаг 3: Миграция** `NNN_workstation_permissions.sql`: колонки, триггер `owner`, таблицы `private.workstations` и `private.workstation_sessions` (RLS включить, грантов `authenticated` нет), `ws_context`, `ws_role_restricted`, `ws_perm`, `ws_perm_raw`; переписать:
  - `public.has_permission(code)` → ветка кэша: `strpos(app.perms, …) > 0` (кэш уже учитывает правило, см. ниже); иначе `private.ws_perm(auth.uid(), public.get_active_venue_id(), code)`.
  - `public.list_my_permissions()` → коды, для которых `ws_perm` истинно (собрать кандидатов: права ролей ∪ рабочие права ролей сегодняшних смен).
  - `public.has_venue_permission(v, code)` → владелец аккаунта как сейчас, иначе `private.ws_perm(auth.uid(), v, code)`.
  - `public.get_active_venue_id()` / `get_active_account_id()` → если `ws_context().station` не null — заведение/аккаунт станции; иначе прежнее тело. Для пользователя без своей роли в заведении станции (подменный в 0б, кальянщик со сменой — у него роль есть) — заведение станции всё равно; в этом этапе вход по ПИНу требует `user_venue_roles` в заведении станции (Задача 2).
  - `private.pgrst_pre_request()` → считает `ws_context` (по JWT) первым, заведение — из него или из профиля, `app.perms` — из того же набора, что `list_my_permissions`; ставит `app.ws_*`.
  - `public.crm_guest_notification_visible(p_venue)` → `private.crm_guest_recipient(p_venue, auth.uid()) and (not private.ws_role_restricted(auth.uid(), p_venue) or (private.ws_context()).venue = p_venue)`. `crm_emit_guest_event` не трогаем: получатели те же, показ — только на станции; `pushed_at = now()` уже исключает web push (292). Проверить `grep -rn "crm.guest" src/app/api/cron` — другие каналы (Telegram) тоже не должны слать ограниченной роли; если есть — фильтровать там же по `ws_role_restricted`.
  - restrictive-политика `audit_logs_crm_station` на `public.audit_logs for select`: `action_code not like 'crm.%' or not private.ws_role_restricted((select auth.uid()), (select public.get_active_venue_id())) or (select (private.ws_context()).station) is not null`.
  - `private.crm_hall_access(v, code)`: вместо `if not has_permission(code)` — `if not has_permission(code) then raise exception '%', case when private.ws_perm_raw(auth.uid(), v, code) then 'Только с рабочей станции заведения' else <прежние тексты> end`. `private.crm_hall_device_allowed(p_venue)` → `not private.ws_role_restricted(auth.uid(), p_venue) or (private.ws_context()).venue = p_venue`. Тем же приёмом — общий helper доступа к гостям в 431 (`grep -n "raise exception 'Нет доступа" supabase/migrations/431_guest_account_scope.sql`).
  - `public.role_set_station_only` и триггер на `user_venue_roles`.
  - Проверки прав в конце миграции (`has_function_privilege`, `has_column_privilege`).
- [ ] **Шаг 4: Тест проходит**, плюс без регрессий: `supabase/tests/hall-reservations.sql`, `hall-venue-tables-access.sql`, `guest-crm.sql`, `guest-notifications.sql`, `guest-account-scope.sql`.
  Expected: все файлы без ошибок.
- [ ] **Шаг 5: Замер.** `explain analyze select public.has_permission('crm.view_guests') from generate_series(1,1000)` до/после на локальной базе без кэша 237; рост — не больше ~2× (на проде кэш 237 не включён, memory `prod_perms_session_context`). Цифры — в комментарий миграции.
- [ ] **Шаг 6: Типы** — точечно в `src/types/database.ts`; `pnpm exec tsc --noEmit`.
- [ ] **Шаг 7: Commit** `Рабочая станция: рабочие права действуют только на станции`.

### Задача 2: Станции, ключ, ПИН и сессии в базе

**Файлы:**
- Создать: `supabase/migrations/NNN+1_workstation_registration.sql`
- Создать: `supabase/tests/workstation-registration.sql`
- Изменить: `src/types/database.ts` (точечно)

**Интерфейсы:**
- Потребляет: таблицы и `private.ws_*` из Задачи 1.
- Производит (таблица): `private.workstation_requests(id uuid pk, code text not null check (code ~ '^[0-9]{4}$'), name text not null, ip text, poll_hash text not null, status text not null default 'pending' check (status in ('pending','approved','rejected','claimed')), account_id uuid, venue_id uuid, workstation_id uuid, decided_by uuid, decided_at timestamptz, created_at timestamptz not null default now(), expires_at timestamptz not null default now() + interval '10 minutes')`; уникальный частичный индекс `(code) where status = 'pending'` (просроченные `pending` при создании нового запроса переводить в `rejected`/удалять).
- Производит (RPC; «S» — только `service_role`, «A» — `authenticated`):
  - S `workstation_request_create(p_name text, p_ip text, p_poll_hash text) returns jsonb` → `{requestId, code, expiresAt}`; лимит: не больше 5 запросов с одного `p_ip` за 10 минут и не больше 200 `pending` всего — иначе «Слишком много запросов, попробуйте через несколько минут».
  - A `workstation_request_find(p_venue uuid, p_code text) returns jsonb` → `{requestId, name, ip, createdAt}` или ошибка «Запрос с таким кодом не найден или истёк»; требует `has_venue_permission(p_venue,'org.manage_venues')` и `not ws_role_restricted(auth.uid(), p_venue)` — иначе «Подтверждать станции может только управляющий или владелец». *Решение исполнителя (дизайн «Оставлено исполнителю», п. 3):* заведение указывает подтверждающий — вводит код с экрана компьютера на вкладке заведения, поэтому аноним не видит ни одного заведения, а список чужих запросов никому не показывается.
  - A `workstation_request_decide(p_request uuid, p_venue uuid, p_approve boolean, p_name text) returns uuid` → создаёт `workstations` (`status='active'`, `approved_by/at`, `key_hash null`), запрос → `approved` с `workstation_id`; при `false` → `rejected`. Журнал `org.workstation.approved` / `org.workstation.rejected`; при подтверждении — уведомление `org.workstation.approved` владельцу и всем, у кого `org.manage_venues` в заведении без ограниченной роли (дизайн §2 «Станции на виду»).
  - S `workstation_request_poll(p_request uuid, p_poll_hash text, p_key_hash text) returns jsonb` → `{status:'pending'|'rejected'|'expired'|'approved', workstationId?}`; при `approved` и `key_hash is null` — записывает `p_key_hash` (один раз), запрос → `claimed`. Повторный poll после `claimed` → `expired`.
  - S `workstation_touch(p_station uuid, p_key_hash text, p_new_key_hash text, p_ip text, p_session uuid) returns jsonb` → `{status:'ok'|'rotate'|'unknown'|'blocked'|'revoked', venueId, accountId, name}`. Алгоритм ключа (дизайн §2 «Как ловим копирование», N = 15 минут):

```
k = p_key_hash
if k = key_hash:
    if not new_key_seen: new_key_seen := true          -- новый ключ впервые предъявлен
    if key_rotated_at < now() - 15 min (или null) and p_new_key_hash not null:
        prev_key_hash := key_hash; key_hash := p_new_key_hash
        new_key_seen := false; key_rotated_at := now(); return 'rotate'
    return 'ok'
elif k = prev_key_hash:
    if new_key_seen: block(station, 'key_reuse'); return 'blocked'   -- ключом пользуются два браузера
    -- ответ со сменой потерялся: выдать другой новый ключ, prev не трогать
    if p_new_key_hash not null: key_hash := p_new_key_hash; key_rotated_at := now(); return 'rotate'
    return 'ok'
else: return 'unknown'
```
    Плюс: `last_seen_at`, `last_ip`; смена `last_ip` → журнал `org.workstation.ip_changed` (ничего не блокирует). Если `p_session` — открытая сессия станции, а строки `auth.sessions` с этим `id` уже нет (GoTrue отозвал семейство refresh-токенов при повторном использовании) → `block(station,'session_lost')`.
  - S `workstation_pin_login(p_station uuid, p_key_hash text, p_pin text, p_ip text) returns jsonb` → `{userId, email, name}` или ошибка с текстом. Порядок: `touch`-проверка ключа (`unknown`/`blocked`/`revoked` → «Станция не узнана» / «Станция заблокирована»); `pin_locked_until > now()` → «Слишком много неверных ПИНов. Попробуйте через N мин.»; кандидаты — `user_venue_roles` в заведении станции, `status='active'`, `fired_at is null`, `terminal_pin = p_pin`, пользователь не забанен; 0 → `pin_failures += 1`, на 5-м — `pin_locked_until = now() + 5 min`, журнал `org.workstation.pin_locked`, уведомление владельцу и директорам; «Неверный ПИН»; больше одного пользователя → «У этого ПИНа несколько сотрудников — обратитесь к управляющему»; один, но без ограниченной роли и без опубликованной смены в ограниченной роли в этот рабочий день → «Рабочая станция нужна только для работы в зале»; успех → `pin_failures = 0`. Проверка ПИНа — в отдельной `private.ws_match_pin(p_venue uuid, p_pin text) returns setof uuid` (дизайн §3: переход на свой ПИН — отдельным шагом).
  - S `workstation_session_open(p_station uuid, p_user uuid, p_session uuid) returns void` → закрывает прежние открытые сессии станции (`close_reason='replaced'`, удаляет их `auth.sessions`), вставляет новую с `business_date = crm_venue_today(venue)`; журнал `org.workstation.login` от имени `p_user`.
  - S `workstation_session_close(p_session uuid, p_reason text) returns void` → `closed_at`, `close_reason`, `delete from auth.sessions where id = p_session`; журнал `org.workstation.logout` (для `manual`/`day_end`).
  - A `workstation_revoke(p_station uuid) returns void` → те же проверки, что `request_find`; `status='revoked'`, закрыть все сессии (`'revoked'`); журнал `org.workstation.revoked`.
  - A `workstation_list(p_venue uuid) returns jsonb` → `[{id, name, status, approvedBy (имя), approvedAt, lastSeenAt, lastIp, closeReason, activeUser (имя или null)}]`, `active` первыми; проверки как у `request_find`.
  - A `workstation_context() returns jsonb` → для текущего `session_id`: `{stationId, stationName, venueId, venueName, userName}` или `null`. Для полосы станции.
  - S `workstation_flag_foreign(p_session uuid) returns void` → `block(station,'foreign_browser')`.
  - `private.ws_block(p_station uuid, p_reason text)` → `status='blocked'`, закрыть сессии с `close_reason='blocked'`, журнал `org.workstation.blocked` с причиной, уведомление «Ключ станции „<имя>“ использован на двух компьютерах — станция заблокирована» (для `key_reuse`; для `session_lost`/`foreign_browser` — «Вход станции „<имя>“ открыт на другом устройстве — станция заблокирована»).
  - Хэши — `sha256` hex строкой, считаются на сервере Next (Задача 3); в базу секрет не приходит.

Шаги:

- [ ] **Шаг 1: Падающий тест** `supabase/tests/workstation-registration.sql`, кейсы:
  - `request_flow`: `request_create` → код из 4 цифр; `as(ud)` `request_find(va, code)` → имя; `decide(true)` → станция `active`; `poll` с верным `poll_hash` → `approved` + ключ записан; второй `poll` → `expired`; `poll` с чужим `poll_hash` → `pending`/ошибка без утечки.
  - `request_expires`: `expires_at = now() - 1s` → `request_find` «не найден или истёк».
  - `request_rate_limit`: 6-й запрос с одного `ip` за 10 минут → «Слишком много запросов».
  - `restricted_cannot_approve`: `uh` с выданным `org.manage_venues` → `request_find` / `decide` / `revoke` падают «Подтверждать станции может только управляющий или владелец».
  - `key_rotation_lost_response`: `touch(k1)` с `key_rotated_at` 16 минут назад и `new=k2` → `rotate`; `touch(k1, new=k3)` (новый ещё не предъявлен) → `rotate`, станция `active`; `touch(k3)` → `ok`.
  - `key_reuse_blocks`: после `rotate` на `k2` и `touch(k2)` → `touch(k1)` → `blocked`, все сессии станции закрыты `blocked`, есть `audit_logs` `org.workstation.blocked` и уведомление директору.
  - `pin_login_rules`: верный ПИН `uh` → `userId`; ПИН `uk` без смены → «нужна только для работы в зале»; ПИН `uk` со сменой в `hostess` сегодня → успех; два сотрудника с одинаковым ПИНом → «несколько сотрудников»; уволенный (`fired_at`) → «Неверный ПИН»; 5 неверных подряд → 6-й с верным ПИНом падает «Слишком много неверных ПИНов», есть `org.workstation.pin_locked`.
  - `session_replace`: `session_open(S1)`, затем `session_open(S2)` → `S1.closed_at` не null, `close_reason='replaced'`.
  - `revoke_closes_sessions`: `revoke` → `ws_context()` под `S2` пустой.
  - Права всех S-функций: `has_function_privilege('authenticated', …, 'EXECUTE') = false`, `('anon', …) = false`.
- [ ] **Шаг 2: Тест падает** (функций нет). Команда — как в Задаче 1, файл `workstation-registration.sql`.
- [ ] **Шаг 3: Миграция** со всеми функциями выше; события журнала пишутся `insert into public.audit_logs(account_id, venue_id, user_id, action_code, entity_type, entity_id, details)` с `entity_type='workstation'`; уведомления — `insert into public.notifications(…)` с `category` и `type` по образцу 338 (`pushed_at null` → общий диспетчер пушей). Получателей уведомлений — одной `private.ws_alert_recipients(p_venue uuid) returns setof uuid` (владелец + `org.manage_venues` без ограниченной роли).
- [ ] **Шаг 4: Тесты Задач 1 и 2 проходят.**
- [ ] **Шаг 5: Типы** — точечно; `pnpm exec tsc --noEmit`.
- [ ] **Шаг 6: Commit** `Рабочая станция: регистрация по коду, ключ, вход по ПИНу в базе`.

### Задача 3: Ключ станции и вход по ПИНу на сервере Next

**Файлы:**
- Создать: `src/lib/workstation/key.ts`, `src/lib/workstation/key.test.mts`
- Создать: `src/lib/workstation/session.ts` (`"server-only"`)
- Создать: `src/lib/workstation/session-id.test.mts`

**Интерфейсы:**
- Производит (`key.ts`, без зависимостей от Next — тестируемо):
  - `WS_KEY_COOKIE = "ws_key"`, `WS_REQUEST_COOKIE = "ws_req"`, `WS_KEY_MAX_AGE = 400 * 24 * 60 * 60`.
  - `newSecret(): string` — 32 байта `crypto.randomBytes`, base64url.
  - `hashSecret(secret: string): string` — sha256 hex (совпадает с тем, что ждёт база).
  - `formatStationCookie(stationId: string, secret: string): string` → `${stationId}.${secret}`.
  - `parseStationCookie(value: string | undefined): { stationId: string; secret: string } | null` — `null` для пустого, без точки, не-uuid `stationId`, пустого секрета.
  - `stationCookieOptions(): { httpOnly: true; secure: boolean; sameSite: "lax"; path: "/"; maxAge: number }` — `secure` = `process.env.NODE_ENV === "production"`.
  - `sessionIdFromAccessToken(token: string): string | null` — claim `session_id` из payload JWT (без проверки подписи: токен только что выдан GoTrue на сервере).
- Производит (`session.ts`):
  - `readStation(): Promise<{ stationId: string; secret: string } | null>` — из `cookies()`.
  - `touchStation(opts: { sessionId: string | null }): Promise<WorkstationTouch>` где `type WorkstationTouch = { status: "ok" | "rotate" | "unknown" | "blocked" | "revoked"; venueId?: string; name?: string }` — вызывает `workstation_touch` admin-клиентом; при `rotate` пишет новую cookie; при `ok` продлевает cookie (тот же value, новый `maxAge`). Только из route handler / server action (там можно писать cookie).
  - `openPinSession(pin: string): Promise<{ ok: true } | { ok: false; error: string }>` — `workstation_pin_login` → `admin.auth.admin.generateLink({ type: "magiclink", email })` → `createClient()` (SSR, cookie-bound) `.auth.verifyOtp({ type: "magiclink", token_hash: properties.hashed_token })` → `sessionIdFromAccessToken(session.access_token)` → `workstation_session_open` → `touchStation` с принудительной сменой ключа (передать `p_new_key_hash`, сбросив `key_rotated_at` — добавить в `workstation_session_open` установку `key_rotated_at = null`, чтобы `touch` сменил ключ сразу). Ошибки базы — через `errorText`. Письмо не отправляется (`generateLink` его не шлёт) — проверить на локальном Inbucket, что писем нет.
  - `closeStationSession(reason: "manual" | "day_end" | "foreign_browser")` — `workstation_session_close` (или `workstation_flag_foreign`) + `supabase.auth.signOut({ scope: "local" })`.

Шаги:

- [ ] **Шаг 1: Тесты** `key.test.mts`: `hashSecret("abc") === "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"`; `parseStationCookie(formatStationCookie(uuid, s))` возвращает исходное; `parseStationCookie("x")`, `("not-uuid.s")`, `(uuid + ".")`, `(undefined)` → `null`; `newSecret()` — 43 символа base64url, два вызова различны. `session-id.test.mts`: `sessionIdFromAccessToken` на собранном вручную `header.payload.sig` с `{"session_id":"…"}` → id; на мусоре → `null`.
- [ ] **Шаг 2: Падают** — `node --test --experimental-strip-types src/lib/workstation/*.test.mts` → `Cannot find module`.
- [ ] **Шаг 3: Реализовать** `key.ts`, затем `session.ts`.
- [ ] **Шаг 4: Тесты проходят**, `pnpm exec tsc --noEmit`.
- [ ] **Шаг 5: Commit** `Рабочая станция: ключ в cookie и вход по ПИНу на сервере`.

### Задача 4: Экран станции: «Сделать рабочей станцией», ожидание кода, ПИН

**Файлы:**
- Создать: `src/app/workstation/layout.tsx`, `page.tsx`, `actions.ts`, `_components/workstation-request.tsx`, `_components/workstation-pin.tsx`
- Создать: `src/app/api/workstation/request/route.ts` (POST — создать запрос; GET — опрос)
- Изменить: `src/lib/supabase/middleware.ts` (`"/workstation"` в `publicPaths`)

**Интерфейсы:**
- Потребляет: Задача 3.
- Производит:
  - `POST /api/workstation/request` `{ name }` → `{ code, expiresAt }`; ставит `ws_req` cookie = `${requestId}.${pollSecret}` (`httpOnly`, 15 минут); IP — первый адрес `x-forwarded-for`, иначе `x-real-ip`.
  - `GET /api/workstation/request` → `{ status }`; при `approved` генерирует секрет, `workstation_request_poll(…, hashSecret(secret))`, ставит `ws_key`, удаляет `ws_req`.
  - server actions в `actions.ts`: `loginWithPin(pin: string)` (`actionResult` → `openPinSession`, затем `redirect` **вне** `actionResult` — на клиенте после успеха `router.replace("/crm/hall")`), `endWork()`.
- Экран (дизайн §2, §3): без `ws_key` — форма «Сделать рабочей станцией»: поле «Название» (подсказка «Стойка»), кнопка; после — «Ждём подтверждения. Код 4821. Попросите управляющего открыть Организация → Заведения → <заведение> → Рабочие станции и ввести этот код», опрос раз в 3 с, по истечении — «Запрос истёк» + «Отправить заново». С валидным ключом (`touchStation` → `ok`/`rotate`) — «<Аккаунт> · Рабочая станция · <Заведение>», блок «Войти в работу» с полем ПИН (цифровое, `inputMode="numeric"`, `autoComplete="off"`, 4–8 цифр). Место под «Открыть смену» — пустое (этап открытия смены). `blocked`/`revoked` → «Станция отключена. Зарегистрируйте компьютер заново» + форма запроса (старую cookie удалить). Ошибки ПИНа — текстом из базы.
- Если на `/workstation` уже открыт вход станции — сразу `redirect("/crm/hall")`.

Шаги:

- [ ] **Шаг 1:** маршруты и экран; `"/workstation"` в `publicPaths` (иначе middleware отправит на `/login`).
- [ ] **Шаг 2: Проверка в браузере** (локальный стенд на `127.0.0.1`, dev-сервер через Bash в фоне — memory `feedback_dev_server_no_preview_launcher`): в чистом профиле открыть `/workstation`, отправить запрос, под директором в другом профиле подтвердить кодом (Задача 7 — до неё вызвать `workstation_request_decide` из psql), увидеть экран ПИНа без перезагрузки; ввести ПИН хостес → «Зал».
- [ ] **Шаг 3:** `pnpm exec tsc --noEmit && pnpm lint`.
- [ ] **Шаг 4: Commit** `Рабочая станция: экран регистрации и входа по ПИНу`.

### Задача 5: Heartbeat станции

**Файлы:**
- Создать: `src/app/api/workstation/heartbeat/route.ts`
- Создать: `src/components/shared/workstation/use-workstation-heartbeat.ts`

**Интерфейсы:**
- `POST /api/workstation/heartbeat` → `{ status: WorkstationTouch["status"] }`; берёт `session_id` из текущей сессии (`supabase.auth.getSession()` → `sessionIdFromAccessToken`), зовёт `touchStation`. `blocked`/`revoked`/`unknown` → `closeStationSession` и ответ клиенту, клиент делает `window.location.assign("/workstation")`.
- `useWorkstationHeartbeat(): void` — раз в 60 с и на `visibilitychange → visible`; один запрос за раз (не стрелять параллельно — иначе гонка смены ключа).

Шаги:

- [ ] **Шаг 1:** реализовать.
- [ ] **Шаг 2: Проверка:** в psql сдвинуть `key_rotated_at` на 16 минут назад → после следующего heartbeat cookie `ws_key` сменилась (DevTools → Application), станция `active`; скопировать старое значение cookie в другой профиль браузера и открыть `/workstation` → станция `blocked`, директору пришло уведомление.
- [ ] **Шаг 3: Commit** `Рабочая станция: heartbeat и смена ключа`.

### Задача 6: Приложение в режиме станции

**Файлы:**
- Изменить: `src/app/(dashboard)/layout.tsx` (найти, где зовётся `getCachedPermissions`)
- Изменить: `src/lib/supabase/server.ts` — `getCachedWorkstation = cache(async () => …)` → `workstation_context`
- Создать: `src/components/shared/workstation/workstation-bar.tsx`
- Изменить: переключатель заведения в оболочке (найти по `grep -rn "switchVenue\|VenueSwitcher" src/components`) — скрыть при станции.

**Интерфейсы:**
- Потребляет: `workstation_context()`, `readStation`, `closeStationSession`, `useWorkstationHeartbeat`.
- Производит: `getCachedWorkstation(): Promise<{ stationId: string; stationName: string; venueId: string; venueName: string; userName: string } | null>`.
- Логика в layout (серверно, до рендера):
  - есть `ws_key` (браузер станции), а `getCachedWorkstation()` → `null` (вход не со станции, закрыт, прошёл рабочий день) → `redirect("/workstation")`; страница `/workstation` при открытой обычной сессии в браузере станции делает `signOut({ scope: "local" })` (рабочий день закончился — дизайн §3 «Выход»: закрывается именно эта сессия; `workstation_session_close(…, 'day_end')`, если запись ещё открыта).
  - `getCachedWorkstation()` не `null`, а `ws_key` нет или его `stationId` другой → `workstation_flag_foreign(session)` и `redirect("/login")` (вход станции унесён в другой браузер — дизайн §2).
  - при станции — `WorkstationBar` над содержимым: «Рабочая станция · <станция> · <заведение>», крупно «Работает: <имя>», кнопка «Завершить работу» (`endWork`, `ConfirmDialog` не нужен — действие обратимое). Хук heartbeat — внутри бара.
- Пункты меню «Резервы»/«Гости» вне станции у ограниченной роли пропадают сами (нет прав в `list_my_permissions`) — проверить, что `nav-sections.ts` и палитра не показывают их по другому признаку.

Шаги:

- [ ] **Шаг 1:** реализовать.
- [ ] **Шаг 2: Проверка в браузере** (сценарии Фокуса ревью 1, 3, 4): хостес на станции видит «Зал»; в другом профиле (её «телефон») того же пользователя — меню без «Резервов» и «Гостей», `/crm/hall` — «Нет доступа»/«Только с рабочей станции заведения», `⌘K` по имени гостя — пусто; на «телефоне» переключить заведение → на станции «Зал» того же заведения после обновления; в psql `update private.workstation_sessions set business_date = business_date - 1` → следующий переход на станции ведёт на `/workstation`; живое обновление «Зала» на станции работает (Realtime передаёт `session_id` в claims — проверить, что брони второй вкладки приходят без обновления), а на «телефоне» подписка на брони ничего не получает; фото гостя через `/api/media` на станции открывается, на «телефоне» — нет.
- [ ] **Шаг 3:** `pnpm exec tsc --noEmit && pnpm lint`.
- [ ] **Шаг 4: Commit** `Рабочая станция: полоса станции и режим станции в приложении`.

### Задача 7: Вкладка «Рабочие станции» в карточке заведения

**Файлы:**
- Создать: `src/app/(dashboard)/org/venues/[venueId]/_components/workstations-tab.tsx`
- Создать: `src/app/(dashboard)/org/venues/[venueId]/workstation-actions.ts`
- Изменить: `src/app/(dashboard)/org/venues/[venueId]/_components/venue-detail-page.tsx` (вкладка после «Инвентаризация»), `page.tsx` (`available.workstations` = `org.manage_venues` в этом заведении и роль пользователя не ограничена — признак отдать из `workstation_list`/отдельного поля)

**Интерфейсы:**
- Потребляет: `workstation_request_find`, `workstation_request_decide`, `workstation_list`, `workstation_revoke`.
- Производит (`workstation-actions.ts`, всё через `actionResult`): `findWorkstationRequest(venueId, code)`, `decideWorkstationRequest(venueId, requestId, approve, name)`, `listWorkstations(venueId)`, `revokeWorkstation(venueId, stationId)`. После действия список перечитывается серверным действием и кладётся в состояние (CLAUDE.md: карточка пишет адрес вкладкой).
- Вид: в шапке вкладки — «Активных станций: N»; блок «Подключить компьютер»: поле «Код с экрана компьютера» → карточка запроса (название, внешний адрес, когда отправлен) с «Подтвердить» (можно поправить название) и «Отклонить»; список станций — название, бейдж статуса («Работает» зелёный / «Отозвана» серый / «Заблокирована» красный + причина), «Подтвердил <имя>, <дата>», «Последний раз <время>», «Адрес <ip>», «Сейчас работает: <имя>»; «Отозвать» — `ConfirmDialog` тоном «опасно»: «Отозвать станцию „<имя>“? Все входы на ней закроются сразу. Чтобы вернуть, компьютер придётся зарегистрировать заново.»

Шаги:

- [ ] **Шаг 1:** реализовать.
- [ ] **Шаг 2: Проверка в браузере:** полный путь Задачи 4 с подтверждением с вкладки; «Отозвать» → на станции через ≤ 60 с (heartbeat) экран «Станция отключена», а запрос к «Залу» отказывает сразу (до heartbeat) — проверить обновлением страницы.
- [ ] **Шаг 3: Commit** `Рабочая станция: вкладка «Рабочие станции» в карточке заведения`.

### Задача 8: Переключатель «Работает только с рабочей станции» на роли

**Файлы:**
- Изменить: `src/app/(dashboard)/people/roles/[roleId]/_components/role-detail-page.tsx` (вкладка «Основное»), `page.tsx` (выбрать `station_only`), actions роли (найти `actions.ts` рядом с `roles/`) — `setRoleStationOnly(roleId, value)` через `actionResult` → `role_set_station_only`.
- Изменить: `src/app/(dashboard)/people/roles/[roleId]/_components/permission-modules.ts` — у рабочих прав подпись «только на станции, если роль ограничена» (по `permissions.station_only`, не списком в коде).

**Интерфейсы:**
- Потребляет: `role_set_station_only` (Задача 1).
- Вид: `Switch` «Работает только с рабочей станции», под ним «Брони, „Зал“ и гости открываются только на компьютере заведения. Остальные права роли работают везде.» У роли владельца переключатель скрыт; если у текущего пользователя ограниченная роль — `disabled` с подсказкой «Изменить может управляющий или владелец».

Шаги:

- [ ] **Шаг 1:** реализовать.
- [ ] **Шаг 2: Тест** `permission-modules.test.mts` — дополнить проверкой, что подпись выводится для прав с `station_only` (по образцу существующих кейсов файла).
- [ ] **Шаг 3: Проверка в браузере:** включить у роли хостес → на «телефоне» хостес меню без «Резервов» после обновления; выключить → вернулись.
- [ ] **Шаг 4: Commit** `Роли: переключатель «Работает только с рабочей станции»`.

### Задача 9: Журнал и уведомления — тексты

**Файлы:**
- Создать: `src/lib/audit/workstations.tsx`; изменить `src/lib/audit/format.tsx` (подключить), `src/lib/audit/modules.ts` / `action-categories.ts` (если префикс `org.workstation.` не покрывается существующими правилами — проверить тестами `modules.test.mts`, `action-categories.test.mts`).
- Изменить: `src/lib/notifications/registry.ts` — типы `org.workstation.approved`, `org.workstation.blocked`, `org.workstation.pin_locked`.

**Интерфейсы:** фразы журнала (дизайн §5):
`requested` — «Компьютер „<имя>“ попросил стать рабочей станцией»; `approved` — «Подтвердил рабочую станцию „<имя>“»; `rejected` — «Отклонил запрос рабочей станции „<имя>“»; `revoked` — «Отозвал рабочую станцию „<имя>“»; `blocked` — «Станция „<имя>“ заблокирована: <причина>» (`key_reuse` → «ключ использован на двух компьютерах», `session_lost`/`foreign_browser` → «вход открыт на другом устройстве»); `login` — «Вошёл в работу на станции „<имя>“»; `logout` — «Завершил работу на станции „<имя>“» (`day_end` → «Вход на станции „<имя>“ закрыт в конце рабочего дня»); `pin_locked` — «Станция „<имя>“: 5 неверных ПИНов, ввод заблокирован на 5 минут»; `ip_changed` — «Станция „<имя>“ работает с нового адреса <ip>». Глаголы — с учётом рода (`src/lib/audit/gender.ts`).

Шаги:

- [ ] **Шаг 1: Тест** — новый `src/lib/audit/workstations.test.mts`: каждая фраза для `details` из SQL-функций Задачи 2 (взять `details` из `supabase/tests/workstation-registration.sql`), неизвестная причина блокировки → общая «станция заблокирована».
- [ ] **Шаг 2:** реализовать; `node --test --experimental-strip-types src/lib/audit/*.test.mts`.
- [ ] **Шаг 3: Commit** `Рабочая станция: события в журнале и уведомления`.

### Задача 10: Справка, документация, финальная проверка

**Файлы:**
- Создать: `docs/handbook/org/workstations.md` (как сделать компьютер станцией, что делать после очистки браузера — зарегистрировать заново, как отозвать, что значит «заблокирована», почему вход по ПИНу и кто им пользуется)
- Изменить: `docs/handbook/README.md` (ссылка), `docs/handbook/people/` — страница ролей (пункт «Работает только с рабочей станции»), `docs/handbook/crm/hall.md` (вне станции у ограниченной роли «Зала» нет)
- Изменить: `docs/superpowers/specs/2026-11-28-guest-crm-hostess-design.md` — «вне станции: ничего» (дизайн «Первые потребители», п. 1)
- Изменить: `CLAUDE.md` — абзац «Рабочая станция» в «Permissions» (правило в `has_permission`, `session_id`, `private.workstation_sessions`, рабочие права = `permissions.station_only`)
- Изменить: встроенная справка заведения/ролей, если есть кнопка «?» на этих экранах (`grep -rln "help" "src/app/(dashboard)/org/venues" "src/app/(dashboard)/people/roles"`).

Шаги:

- [ ] **Шаг 1:** справка и документация.
- [ ] **Шаг 2: Полная проверка:** `pnpm exec tsc --noEmit`, `pnpm lint`, `node --test --experimental-strip-types "src/**/*.test.mts"`, все `supabase/tests/workstation-*.sql`, `hall-*.sql`, `guest-*.sql` против свежего `pnpm db:reset`; сценарии браузера Задач 4–8 ещё раз одним проходом.
- [ ] **Шаг 3: Commit** `Рабочая станция: справка и документация`; PR в `main`, CI зелёный, мерж — только по команде Павла. После мержа — миграции на прод через SSH (memory `prod_migration_drift_122`, `feedback_prod_db_check_first`), деплой — вручную.
- [ ] **Шаг 4: До включения на проде:** роли хостес права на брони и гостей сейчас не выданы (дизайн «Первые потребители», п. 1). Порядок включения — с Павлом: зарегистрировать станцию → включить переключатель роли → выдать роли права `crm.*`.
