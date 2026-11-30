# Рабочая станция v2 — план реализации

> **Для исполнителя-агента:** ОБЯЗАТЕЛЬНЫЙ ПОД-НАВЫК: superpowers:subagent-driven-development (рекомендуется) или superpowers:executing-plans. Шаги — чекбоксы (`- [ ]`).

**Цель:** переделать уже реализованную станцию (этап 0а) по дизайну v2: доступ к станции — право должности, на станции только её набор, подключение одноразовым кодом из карточки заведения, экраны по утверждённому макету.

**Архитектура:** правило прав остаётся в базе (`has_permission` и соседи из миграции 450), но меняется: в обычной сессии — обычные права без исключений; в сессии станции — только набор станции и только при доступе к станции (`workstation.access` у должности или у должности сегодняшней смены). «Ограниченная роль» и всё вокруг неё удаляются. Подключение — код хэшем в базе, компьютер обменивает его на ключ станции. Экраны станции — React по макету с Web Animations.

**Стек:** Next.js 15, Supabase (Postgres RLS, GoTrue), shadcn/ui, `node:test`.

**Дизайн:** [`docs/superpowers/specs/2026-11-30-workstation-v2-design.md`](../specs/2026-11-30-workstation-v2-design.md) (главный) + [дизайн от 28.11](../specs/2026-11-28-workstation-design.md) (что не заменено). Макет экранов: [`docs/superpowers/specs/assets/2026-11-30-workstation-screens.html`](../specs/assets/2026-11-30-workstation-screens.html) — открыть в браузере и повторить поведение. Предыдущий план (этап 0а, уже сделан): [`2026-11-30-workstation.md`](2026-11-30-workstation.md).

## Общие ограничения

- Ветка `claude/workstation-plan`, уже перебазирована на `main` (коммит `4feeb8e1`). Миграции станции — `450_workstation_permissions.sql` и `451_workstation_registration.sql` (после перебазирования на `main` с `450_crm_guest_friends_photo` — `451`/`452`, после вливания `main` с 454 — **`455_workstation_permissions.sql` и `456_workstation_registration.sql`**; номера в задачах ниже — прежние); они не на проде и не в `main` — **правим эти файлы на месте**, новых миграций поверх не добавляем. Перед мержем ещё раз сверить номера с `origin/main` и открытыми PR.
- **Никогда `pnpm db:reset`**: локальная база `supabase_db_crm` общая с другими сессиями. Локально применены старые версии 447/448 этой ветки (в `schema_migrations` как 447/448). Первый, кто трогает базу (Task 1), снимает объекты станции (`drop schema`-уровень не трогать: удалять только свои функции, таблицы `private.workstation*`, колонки `station_only`, право), накатывает недостающие миграции `main` (`447_payroll_probation_rate`, `449_crm_guest_visits` и всё, чего нет в `schema_migrations`), затем 450 и 451 через `docker exec -i supabase_db_crm psql -U postgres -1 -v ON_ERROR_STOP=1 < file`, и правит строки `schema_migrations` (убрать 447/448 станции, записать 447 payroll, 449, 450, 451). SQL-тесты: `docker exec -i supabase_db_crm psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/<file>.sql`.
- Конвенции миграций — `CLAUDE.md`: `set search_path` в каждой функции, `(select auth.uid())`, revoke у `public, anon, authenticated` для серверных функций, проверка грантов `has_function_privilege`/`has_table_privilege` с `raise exception`, тексты `raise exception` по-русски, композитные FK `(account_id, …)`.
- Набор станции (`permissions.station_only = true`): `crm.view_reservations`, `crm.manage_reservations`, `crm.cancel_reservation`, `crm.view_guests`, `crm.view_guest_details`, `crm.manage_guests`, `crm.view_loyalty`. Не в наборе: `crm.manage_loyalty`, `crm.adjust_loyalty_balance`.
- Новое право: `workstation.access`, модуль `workstation`, описание «Доступ к рабочей станции заведения». Выдаётся при миграции всем ролям с `code = 'owner'`; другим — нет.
- Код подключения: 6 цифр, 15 минут, один раз, в базе sha256 hex; уникален среди действующих. Лимиты: 5 неверных с адреса за 10 минут; больше 300 неверных по системе за 10 минут → все действующие коды гасятся + уведомления.
- ПИН — ровно 4 цифры (сервер и экран).
- Сохраняется без изменений (код этапа 0а): ключ `ws_key` и его смена/окно 30 с/ловля копии, heartbeat, конец рабочего дня, отзыв, блокировка, `session_reuse` → закрыть вход, вход по ПИНу кассы, 5 неудач за 15 минут → ввод закрыт на 5 минут, выход «только на этом устройстве».
- UI — `docs/design-system.md` (токены, `ConfirmDialog`/`useConfirm`, бейджи) и `docs/motion.md` (`--ease-soft`, `--ease-draw`); `prefers-reduced-motion` → только проявление. Тексты — по-русски, без подписи «можно печатать с клавиатуры».
- Проверки перед коммитом задачи: `pnpm exec tsc --noEmit`, `pnpm lint`, затронутые `*.test.mts`, затронутые SQL-тесты. Браузер — `127.0.0.1`, dev-сервер через Bash в фоне с `TZ=UTC`, останавливать только свой процесс по PID.

## Фокус ревью

1. **Директор/владелец на станции.** Вошёл по ПИНу (у владельца есть `workstation.access`) — видит только «Резервы» и «Гости»; финансы, люди, настройки закрыты и в меню, и прямым запросом, и обходом `is_account_owner` (заметки гостя 444, исключения 441). Тест — Task 1 `owner_on_station`.
2. **Хостес с CRM «нет» и доступом к станции с телефона** — ни резервов, ни гостей, ни уведомлений о гостях, ни поиска, ни журнала `crm.*`; на станции — всё из набора. Тест — Task 1 `access_without_crm`.
3. **Подменный/кальянщик со сменой в должности с доступом** — на станции набор есть, вне станции его права не меняются; смена неопубликованная или вчерашняя — нет набора. Тест — Task 1 `shift_access`.
4. **Подбор кода подключения** с одного и с многих адресов: после 5 промахов с адреса — отказ; после 300 по системе — все действующие коды погашены, следующая попытка с верным старым кодом не проходит. Тест — Task 2 `activation_limits`.
5. **«Новый код» для заблокированной станции** — после активации прежний ключ не работает, открытые входы закрыты, станция `active`, запись та же. Тест — Task 2 `reissue_code`.

---

### Task 1: Новое правило прав в базе (миграция 450)

**Файлы:**
- Изменить: `supabase/migrations/450_workstation_permissions.sql`
- Изменить: `supabase/tests/workstation-permissions.sql`
- Изменить: `src/types/database.ts` (точечно: убрать `roles.station_only`, `role_set_station_only`; добавить новое, если появилось в `public`)

**Интерфейсы:**
- Производит:
  - `public.permissions.station_only` — смысл «входит в набор станции»; `true` ровно для 7 кодов набора.
  - право `workstation.access` + гранты всем ролям `code='owner'`.
  - `private.ws_has_access(u uuid, v uuid, d date) returns boolean` — у `u` в `v` активная роль с `workstation.access` **или** опубликованная смена в рабочий день `d` (через `private.crm_hall_clock`/`crm_business_date`) в роли с `workstation.access`.
  - `private.ws_perm_in(...)` / `ws_perm_set(...)` переписаны под правило:
    ```
    if ctx.station is null:   return own(u, v, code)            -- обычные права, без исключений
    if v <> ctx.venue:        return false
    return station_only(code) and ws_has_access(u, v, ctx.business_date)
    ```
  - `public.is_account_owner(p_account_id)` → `false` в сессии станции (`(private.ws_context()).station is not null`); иначе прежнее тело. Owner-шорткат в `has_venue_permission` — только вне станции (уже так).
  - `private.ws_perm_raw(u, v, code)` → «есть доступ к станции, и code из набора» (для текста «Только с рабочей станции заведения» в `crm_hall_access`/`crm_guest_access`); вне этого — прежние тексты.
  - `private.crm_guest_recipient(v, u)` → прежние получатели **или** у `u` есть доступ к станции в `v` (без учёта смены); `public.crm_guest_notification_visible(p_venue)` → `has_permission('crm.view_guests')` в обычной сессии, иначе (сессия станции `p_venue`) — доступ к станции.
  - `private.crm_hall_device_allowed(p_venue)` → `true` (проверку делает правило); оставить функцию ради совместимости вызовов.
- Удалить: `roles.station_only` и её триггер владельца, колоночный грант `update(station_only)`, `public.role_set_station_only`, триггер-защиту на `user_venue_roles`, `private.ws_role_restricted`, `private.ws_restricted_off_station`, `private.ws_restricted_venues`, политику `audit_logs_crm_station`, событие `role.station_only_changed`. Проверочный DO-блок в конце — под новый состав.

Шаги:
- [ ] **Шаг 1: Привести локальную базу в порядок** (см. «Общие ограничения»): снять объекты станции, накатить недостающие миграции `main`, записать `schema_migrations`. Проверка: `select version from supabase_migrations.schema_migrations order by version desc limit 6` показывает 449, 447 (payroll) и нет станционных 447/448.
- [ ] **Шаг 2: Переписать тест** `supabase/tests/workstation-permissions.sql` (фикстура: заведения `va`, `vb`; роли `hostess` — `workstation.access`, без `crm.*`, с `schedule.view_all`; `director` — все `crm.*`, `org.manage_venues`, без `workstation.access`; `owner` — системная, все права; `hookah` — без `crm.*` и без доступа). Кейсы:
  - `access_without_crm`: hostess вне станции — `has_permission('crm.view_reservations') = false`, `crm_guest_notification_visible(va) = false`, `crm_hall_day(va,null)` падает «Только с рабочей станции заведения», `schedule.view_all = true`; в сессии станции `va` — все 7 кодов набора `true`, `crm.manage_loyalty = false`, `schedule.view_all = false`, `crm_guest_notification_visible(va) = true`.
  - `director_everywhere`: director вне станции — `crm.*` `true`; в сессии станции (вход ему открыт только при доступе — здесь эмулируем строку сессии) — `false` для всего, т.к. нет доступа.
  - `owner_on_station`: owner в сессии станции `va` — набор `true`, `org.manage_venues = false`, `finance.*`/`people.*` `false`, `is_account_owner(<аккаунт>) = false`, `has_venue_permission(va,'org.manage_venues') = false`; вне станции — всё `true`.
  - `shift_access`: hookah со сменой сегодня в `hostess` — на станции набор `true`, вне станции `crm.* = false`; смена неопубликованная/вчерашняя — набор `false`.
  - `ws_venue_override`, `ws_session_expires_next_business_day`, `ws_closed_or_revoked`, `pre_request_cache_matches`, сверка `ws_perm`/`has_permission`/`list_my_permissions` по всему реестру — сохранить из текущего файла, переписав под новое правило.
  - удалить кейсы про ограниченную роль, `role_set_station_only`, триггер ролей, `audit_restricted_other_venue`.
- [ ] **Шаг 3: Тест падает** на текущей 450 (накатить текущую, прогнать) — ожидаемо: `workstation.access` не существует.
- [ ] **Шаг 4: Переписать 450** по «Интерфейсам»; снять старые объекты локально, накатить новую 450, затем текущую 451 (её правит Task 2 — если 451 не накатывается из-за удалённых функций (`ws_role_restricted` и т.п.), минимально поправить вызовы в 451 на `ws_has_access`, не меняя остального).
- [ ] **Шаг 5: Тесты** `workstation-permissions.sql` (все PASS) и регресс: `workstation-registration.sql`, `hall-venue-tables-access.sql`, `guest-crm.sql`, `guest-notifications.sql`, `guest-account-scope.sql` и SQL-тесты новых CRM-миграций `main` (`ls supabase/tests | grep -i -E "guest|visit|note|pass"`). `hall-reservations.sql` в `main` устарел — прогнать и сравнить с результатом без станции.
- [ ] **Шаг 6: Обходы мимо `has_permission`** в CRM-миграциях `main` (`grep -n "is_account_owner\|owner_id" supabase/migrations/4[3-4]*.sql`): убедиться, что все идут через `is_account_owner`/`has_permission`/`has_venue_permission` (то есть закрыты на станции правкой выше); если есть прямое `owner_id = auth.uid()` в функции, которую можно вызвать со станции, — добавить в тест кейс и закрыть в 450 (переопределением функции, если она не меняется дальше в `main`).
- [ ] **Шаг 7: Типы** точечно, `pnpm exec tsc --noEmit` (ошибки в UI, который ещё использует `role_set_station_only`, — убрать вызовы в Task 6; сейчас допустимо закомментировать/удалить действие `setRoleStationOnly` и блок «Вход», если без этого не собирается).
- [ ] **Шаг 8: Commit** `Рабочая станция v2: доступ к станции вместо ограниченной роли`.

### Task 2: Подключение кодом в базе (миграция 451)

**Файлы:**
- Изменить: `supabase/migrations/451_workstation_registration.sql`
- Изменить: `supabase/tests/workstation-registration.sql`
- Изменить: `src/types/database.ts` (точечно)

**Интерфейсы:**
- Потребляет: Task 1 (`ws_has_access`).
- Производит:
  - `private.workstations.status` добавляет `'pending'` (создана, ещё не подключена). Поля кода — на выбор исполнителя: `activation_code_hash text`, `activation_expires_at timestamptz` в `private.workstations` **или** отдельная таблица с композитным FK; уникальность действующего хэша — частичным уникальным индексом.
  - `private.workstation_activation_misses(ip text, at timestamptz)` (или аналог) для лимитов.
  - A `public.workstation_create(p_venue uuid, p_name text) returns jsonb` → `{stationId, code, expiresAt}`; право `org.manage_venues` в `p_venue` (через `has_venue_permission` — в сессии станции его нет). Журнал `org.workstation.created` (details: name).
  - A `public.workstation_new_code(p_station uuid) returns jsonb` → `{code, expiresAt}`; для `pending`, `active`, `blocked` (не `revoked`). Журнал `org.workstation.code_issued`.
  - S `public.workstation_activate(p_code_hash text, p_key_hash text, p_ip text) returns jsonb` → `{stationId, name, venueName}` или `{error:'Код не подошёл'}` / `{error:'Слишком много попыток, попробуйте через несколько минут'}` (возврат, не исключение — чтобы промах сохранился). Успех: ключ записан (`key_hash`, `prev_key_hash = null`, `lost_key_hash = null`, `new_key_seen = true`, `key_rotated_at = now()`), код погашен, все открытые сессии станции закрыты (`replaced`), `status = 'active'`, `approved_by` = кто выдал код, `approved_at = now()`. Журнал `org.workstation.activated` (user_id = выдавший код), уведомление `org.workstation.activated` «Станция „<имя>“ подключена» (получатели — `ws_alert_recipients`).
  - Лимиты: ≥5 промахов с `p_ip` за 10 минут → отказ без проверки кода; ≥300 промахов по системе за 10 минут → погасить все действующие коды (станции остаются в своём статусе, `pending` остаются `pending`), уведомление `org.workstation.codes_reset` «Коды подключения станций сброшены — выдайте новый» получателям каждой затронутой станции, журнал `org.workstation.codes_reset`; счётчик сбрасывается.
  - `workstation_list(p_venue)` — добавить `codeExpiresAt` (если код действует) и статус `pending`; сам код не возвращать.
  - `ws_pin_eligible` → через `ws_has_access`; `workstation_pin_login` принимает только `^\d{4}$` (иначе `{error:'Введите ПИН из 4 цифр'}`, в счётчик не идёт).
- Удалить: `private.workstation_requests`, `workstation_request_create/find/decide/poll`, `private.workstation_find_misses`, связанные события и уведомления (`org.workstation.approved/rejected/requested`).

Шаги:
- [ ] **Шаг 1: Тест** `workstation-registration.sql` — новые кейсы:
  - `create_and_activate`: директор `workstation_create(va,'Стойка')` → код из 6 цифр, станция `pending`; `workstation_activate(sha(code), sha(k1), '1.1.1.1')` → `stationId`, станция `active`, `key_hash = sha(k1)`; повторно тем же кодом → `{error:'Код не подошёл'}`; есть уведомление и события `created`, `activated` от директора.
  - `code_expires`: `activation_expires_at` в прошлом → `{error:'Код не подошёл'}`.
  - `activation_limits`: 5 промахов с `ip1` → 6-я (даже с верным кодом) `Слишком много попыток`; с `ip2` верный код проходит; 300 промахов с разных `ip` → все действующие коды погашены, верный старый код → `Код не подошёл`, уведомления `codes_reset`.
  - `reissue_code`: станция `blocked` с открытой сессией → `workstation_new_code` → активация новым кодом с `k2`: `touch(k1)` → `unknown`, сессия закрыта (`replaced`), статус `active`, `id` тот же.
  - `hostess_cannot_create`: у hostess нет `org.manage_venues` → `workstation_create` отказ «Нет права…»; в сессии станции у owner — тоже отказ.
  - `pin_four_digits`: `pin_login(..., '12345')` → `{error:'Введите ПИН из 4 цифр'}`, `pin_fail_at` не растёт; вход hostess по 4-значному ПИНу — успех; hookah без доступа и без смены — «Рабочая станция нужна только для работы в зале».
  - сохранить: ротация ключа, окно 30 с, `lost_key`, `key_reuse`, `session_lost`, `session_reuse`, `foreign_browser`, отзыв, конец дня, 5 неудач за 15 минут, права функций (`has_function_privilege` — S только `service_role`, A только `authenticated`).
  - удалить кейсы запросов и поиска.
- [ ] **Шаг 2: Тест падает** (нет `workstation_create`).
- [ ] **Шаг 3: Переписать 451**, снять старые объекты локально, накатить.
- [ ] **Шаг 4: Тесты** `workstation-registration.sql` и `workstation-permissions.sql` — PASS.
- [ ] **Шаг 5: Типы**, `tsc` (вызовы `workstation_request_*` в UI убирают Task 3 и Task 6; если не собирается — допустимо удалить их вызовы сейчас).
- [ ] **Шаг 6: Commit** `Рабочая станция v2: подключение одноразовым кодом`.

### Task 3: Подключение и вход на сервере Next

**Файлы:**
- Создать: `src/app/api/workstation/activate/route.ts`
- Удалить: `src/app/api/workstation/request/route.ts`, всё про `ws_req` в `src/lib/workstation/key.ts`/`cookie-names.ts`
- Изменить: `src/app/workstation/actions.ts` (`loginWithPin` — только `^\d{4}$`), `src/app/(dashboard)/org/venues/[venueId]/workstation-actions.ts`, `workstation-read.ts`
- Тест: `src/lib/workstation/key.test.mts` (убрать `WS_REQUEST_COOKIE`), новый `src/lib/workstation/activation-code.test.mts`

**Интерфейсы:**
- Потребляет: Task 2 RPC.
- Производит:
  - `src/lib/workstation/activation-code.ts`: `normalizeActivationCode(input: string): string | null` (только 6 цифр, пробелы/дефисы убрать) — чистая функция; `newActivationCode(): string` для тестов не нужна (код генерирует база).
  - `POST /api/workstation/activate` `{ code }` → 200 `{ name, venueName }` + `Set-Cookie ws_key` (новый секрет, `hashSecret`) или 400 `{ error }`; проверки `crossSite()` и `content-type: application/json` как в прежнем маршруте; IP — `clientIp`.
  - Экшены вкладки (через `actionResult`): `createWorkstation(venueId, name) → { stationId, code, expiresAt, stations }`, `issueWorkstationCode(venueId, stationId) → { code, expiresAt, stations }`, `listWorkstations`, `revokeWorkstation` (прежние). `findWorkstationRequest`/`decideWorkstationRequest` удалить.
  - `workstation_context()`/`readStation`/`touchStation`/`openPinSession`/heartbeat — без изменений контракта.

Шаги:
- [ ] **Шаг 1: Тест** `activation-code.test.mts`: `"482915"`, `" 482 915 "`, `"482-915"` → `"482915"`; `"48291"`, `"4829150"`, `"abc123"`, `""` → `null`.
- [ ] **Шаг 2: Падает → реализовать → проходит.**
- [ ] **Шаг 3:** маршрут, экшены, удаление старого; `tsc`, `lint`, `node --test src/lib/workstation/*.test.mts`.
- [ ] **Шаг 4: curl-проверка:** `workstation_create` через psql от директора → `POST /api/workstation/activate` с кодом → 200 и `Set-Cookie: ws_key`; повтор → 400 «Код не подошёл»; кросс-сайт → 403.
- [ ] **Шаг 5: Commit** `Рабочая станция v2: подключение кодом на сервере`.

### Task 4: Экраны станции по макету

**Файлы:**
- Изменить: `src/app/workstation/page.tsx`, `src/app/workstation/layout.tsx`
- Удалить: `src/app/workstation/_components/workstation-request.tsx`
- Создать: `src/app/workstation/_components/activation-screen.tsx`, `activated-screen.tsx`, `pin-screen.tsx`, `entry-greeting.tsx`, `digit-cells.tsx` (6 клеток), `pin-pad.tsx` (точки + клавиатура 3×4)
- Создать: `src/lib/workstation/greetings.ts`, `src/lib/workstation/greetings.test.mts`
- Изменить: `src/app/workstation/_components/workstation-pin.tsx` (заменить на `pin-screen.tsx` или удалить)

**Интерфейсы:**
- Потребляет: `POST /api/workstation/activate`, `loginWithPin(pin)`, `endStaleSession()`, `dropStationKey()` (Task 3/этап 0а).
- Производит (`greetings.ts`, чистый модуль):
  - `GREETINGS: { common: string[]; male: string[]; female: string[] }` — **ровно фразы из макета** (24 общих, 6 «он», 6 «она»; скопировать дословно из `docs/superpowers/specs/assets/2026-11-30-workstation-screens.html`, константы `N`, `M`, `F`).
  - `pickGreeting(gender: "male" | "female" | null, last: string | null, random?: () => number): string` — пул `common` + по полу; не равна `last`, если пул > 1.
  - `tidyPhrase(s: string): string` — неразрывный пробел перед `—` и перед последним словом длиной ≤ 3.
- Экраны и поведение — **как в макете** (размеры, тексты, порядок анимаций, тайминги):
  - подключение: 6 клеток 56×68, ввод с клавиатуры (цифры, Backspace) и вставкой (`paste` → `normalizeActivationCode`); после 6-й цифры — запрос; ошибка → клетки встряхиваются, текст ошибки, очистка;
  - «Станция „<имя>“ готова» + «<заведение> · теперь здесь входят по ПИНу»: кольцо `--ease-draw` 1 с, галочка, 16 точек-разлёт; через ~3 с — экран ПИНа (`router.refresh()`);
  - ПИН: «Войти в работу», «ПИН — тот же, что на кассе», 4 точки, клавиатура 3×4 (кнопки 76×58), ввод с клавиатуры; после 4-й цифры — `loginWithPin`; ошибка — точки красные + встряхивание + текст из сервера;
  - вход: точки слетаются → одна вырастает → аватар (фото через `avatarImageUrl` если есть, иначе инициалы `personInitials`) + кольцо → подъём, «Доброй смены, <имя>!» по буквам (шаг 28 мс), фраза `tidyPhrase(pickGreeting(gender, last))`, полоска 3,2 с → переход на `/crm/hall`; клик/Enter — сразу. Последняя фраза — `localStorage` (`ws_last_greeting`). Имя и пол — из ответа `loginWithPin` (расширить ответ: `{ ok: true, firstName, initials, avatarUrl, gender }`, данные читать admin-клиентом по `userId`).
  - «прилёт в полосу»: перед переходом записать в `sessionStorage` (`ws_arrival`) прямоугольник аватара; `WorkstationBar` (Task 5) при монтировании, если флаг есть, проигрывает FLIP-полёт аватара из этого прямоугольника в своё место и проявление «Работает: <имя>», затем удаляет флаг. Карточки «Резервов» и так проявляются по очереди (`.table-row-in`).
  - станция отключена/заблокирована/неизвестна: «Станция отключена» + «Попросите управляющего выдать новый код в карточке заведения» + сразу клетки кода.
  - `prefers-reduced-motion`: без полётов и прорисовок, только проявление; приветствие 1,5 с.
- Подписи «Можно печатать с клавиатуры» нет.

Шаги:
- [ ] **Шаг 1: Тест** `greetings.test.mts`: длины пулов 24/6/6; `pickGreeting("female", …)` никогда не возвращает фразу из `male` (1000 прогонов с детерминированным `random`); `pickGreeting(null, …)` — только `common`; не повторяет `last`; `tidyPhrase("Улыбка — половина сервиса. Вторая половина — ты")` содержит `" —"` и `" ты"`.
- [ ] **Шаг 2: Падает → реализовать `greetings.ts` → проходит.**
- [ ] **Шаг 3:** экраны и компоненты.
- [ ] **Шаг 4: Проверка в браузере** на полном пути: директор выдаёт код (psql или Task 6, если готова) → ввод кода с клавиатуры и вставкой → анимация → ПИН с клавиатуры → приветствие (проверить «она»/«он»/без пола через `profiles.gender`) → «Резервы». Неверный код, неверный ПИН, ПИН из 5 цифр (ввести нельзя), reduced motion (DevTools → Rendering → emulate). Сравнить с макетом бок о бок.
- [ ] **Шаг 5:** `tsc`, `lint`; commit `Рабочая станция v2: экраны подключения, ПИНа и приветствия`.

### Task 5: Оболочка станции: только станционные разделы

**Файлы:**
- Изменить: `src/app/(dashboard)/layout.tsx`, `src/lib/supabase/middleware.ts`, `src/components/shared/sidebar.tsx`, `src/components/shared/nav-sections.ts` (или место фильтра меню), палитра (`src/components/shared/palette-actions.ts`, `src/lib/command-palette/search.ts`), колокольчик уведомлений, `src/components/shared/workstation/workstation-bar.tsx`
- Создать: `src/lib/workstation/station-paths.ts`, `src/lib/workstation/station-paths.test.mts`

**Интерфейсы:**
- Производит: `STATION_PATHS = ["/crm/hall", "/crm/guests"] as const`; `isStationPath(pathname: string): boolean` (точное совпадение или префикс с `/`; `/workstation` и `/api/*` — тоже разрешены).
- В сессии станции:
  - меню — только пункты, чей путь `isStationPath` («Резервы», «Гости»); раздел «Главная», профиль, переключатель заведений, режим просмотра за сотрудника, справка вне станции — скрыты; меню профиля — только «Завершить работу»;
  - палитра ⌘K — только гости и переходы на станционные пути;
  - колокольчик — только уведомления `crm.guest.*` (остальное не показывать);
  - переход на нестанционный путь (страница) → `redirect("/crm/hall")` в layout (и в middleware для браузера с `ws_key`, без запроса к базе для обычных браузеров);
- `WorkstationBar` — как в макете: «Рабочая станция · <станция>», аватар 26 px (фото/инициалы), «Работает: <имя>» 15 px semibold, кнопка «Завершить работу»; проигрывание «прилёта» по `sessionStorage.ws_arrival` (см. Task 4).

Шаги:
- [ ] **Шаг 1: Тест** `station-paths.test.mts`: `/crm/hall`, `/crm/hall?x=1`→по pathname `true`; `/crm/guests/123` `true`; `/crm/guestsX` `false`; `/finance` `false`; `/workstation` `true`.
- [ ] **Шаг 2: Падает → реализовать → проходит.**
- [ ] **Шаг 3:** оболочка; проверка в браузере: на станции под owner и под hostess — меню из двух пунктов, `/finance/transactions` → `/crm/hall`, ⌘K не находит сотрудников/страницы вне станции, колокольчик без чужих уведомлений; «прилёт» аватара после входа.
- [ ] **Шаг 4:** `tsc`, `lint`; commit `Рабочая станция v2: на станции только её разделы`.

### Task 6: Вкладка «Рабочие станции», права доступа, ПИН в карточке

**Файлы:**
- Изменить: `src/app/(dashboard)/org/venues/[venueId]/_components/workstations-tab.tsx`
- Изменить: `src/app/(dashboard)/people/roles/[roleId]/_components/permission-modules.ts` (+ тест), `permission-section.tsx`, `role-detail-page.tsx`, `role-permissions-tab.tsx`, `page.tsx`, `src/app/(dashboard)/people/roles/actions.ts`
- Изменить: карточка сотрудника — поле ПИНа (`src/app/(dashboard)/people/staff/[userId]/_components/staff-detail-page.tsx` или где редактируется `terminal_pin`)

**Интерфейсы:**
- Вкладка: кнопка «Добавить станцию» → окно «Название» → после создания в том же окне крупно код `482 915` (шрифт `text-4xl`, `tabular-nums`), «Действует ещё 14:52» (обратный отсчёт до `expiresAt`), кнопка «Скопировать», подпись «Откройте на компьютере у стойки адрес <origin>/workstation и введите код». Список станций: бейджи «Работает» (success) / «Ждёт подключения» (warning, + «код действует до HH:MM» или «код истёк») / «Заблокирована» (danger, причина) / «Отозвана» (neutral); кнопки «Новый код» (кроме отозванных) — открывает то же окно с кодом; «Отозвать» — `ConfirmDialog` как сейчас. Поиск запроса по коду — удалить.
- Права доступа: новый раздел `PermissionSectionDef` `{ id: "workstation", label: "Рабочая станция", modules: ["workstation"], levels: [{ id: "access", label: "Доступ", description: "На компьютере заведения: резервы, гости и всё для работы за стойкой. Вне станции действуют остальные права должности", add: ["workstation.access"] }] }` — вид «Нет / Доступ» существующим `PermissionSection`. Подпись «только на станции» у CRM-прав — удалить; `stationOnlyCodes` — удалить (с тестом). Блок «Вход» и переключатель на «Основном», `setRoleStationOnly`, `useConfirm` для него — удалить.
- Карточка сотрудника: если `terminal_pin` задан и не `^\d{4}$` — под полем предупреждение «На рабочей станции работает только ПИН из 4 цифр» (цвет warning по DS).

Шаги:
- [ ] **Шаг 1: Тест** `permission-modules.test.mts`: раздел `workstation` есть, единственный уровень содержит ровно `["workstation.access"]`; CRM-раздел не содержит `workstation.access`; удалить тест `stationOnlyCodes`.
- [ ] **Шаг 2: Падает → реализовать → проходит.**
- [ ] **Шаг 3:** вкладка и карточка; проверка в браузере: выдать код, скопировать, подключить компьютер (Task 4), «Новый код» для подключённой станции → старый браузер-станция на следующем запросе — «Станция отключена»; права: включить «Доступ» у «Управляющего», CRM поставить «Нет» → с телефона нет «Резервов», на станции есть.
- [ ] **Шаг 4:** `tsc`, `lint`; commit `Рабочая станция v2: вкладка станций, доступ в правах, ПИН из 4 цифр`.

### Task 7: Журнал, уведомления, справка, финальная проверка

**Файлы:**
- Изменить: `src/lib/audit/workstations-text.ts`, `workstations.tsx`, `workstations.test.mts`, `src/lib/audit/action-categories.ts` (суффиксы `.created`, `.code_issued`, `.activated`, `.codes_reset` — проверить, что попадают в категории), `src/lib/notifications/registry.ts` (`org.workstation.activated`, `org.workstation.codes_reset`; убрать `approved`)
- Изменить: `docs/handbook/org/workstations.md`, `docs/handbook/org/venues.md`, `docs/handbook/people/roles.md`, `docs/handbook/people/staff*` (ПИН из 4 цифр — найти страницу), `CLAUDE.md` (абзац «Рабочая станция» — переписать под v2: доступ `workstation.access`, набор станции `permissions.station_only`, `is_account_owner` на станции `false`, подключение кодом, миграции 450/451), `BACKLOG.md` (пункт «Тема „Вечерний зал“ для станции» со ссылкой на макет v1 в `.superpowers` не давать — описать словами)
- Изменить: `docs/superpowers/specs/2026-11-28-workstation-design.md` — в шапке строка «Частично заменён дизайном v2 (2026-11-30-workstation-v2-design.md): доступ, подключение, экраны».

Фразы журнала (род — `gender.ts`): `created` — «добавил(а) рабочую станцию «X»»; `code_issued` — «выдал(а) код подключения станции «X»»; `activated` — «подключил(а) рабочую станцию «X»» (автор — выдавший код); `codes_reset` — «Система сбросила коды подключения станций: слишком много неверных попыток». Тест сверяет коды с вызовами аудита в 451 в обе стороны (как сейчас).

Шаги:
- [ ] **Шаг 1: Тест** `workstations.test.mts` под новые коды → падает → фразы → проходит; `node --test --experimental-strip-types "src/lib/audit/*.test.mts" "src/lib/notifications/*.test.mts"`.
- [ ] **Шаг 2:** справка, `CLAUDE.md`, `BACKLOG.md`, шапка старого дизайна.
- [ ] **Шаг 3: Полная проверка:** `pnpm exec tsc --noEmit`, `pnpm lint`, `node --test --experimental-strip-types "src/**/*.test.mts"` (известно: `provision.integration.test.mts` требует флага, не наш), все `supabase/tests/workstation-*.sql` и CRM-тесты из Task 1 шага 5; сквозной проход в браузере: выдать код → подключить → ПИН → приветствие → «Резервы» под hostess; телефон hostess без CRM; owner на станции видит только два раздела; «Новый код»; «Отозвать»; heartbeat → «Станция отключена».
- [ ] **Шаг 4:** commit `Рабочая станция v2: журнал, уведомления, справка`. PR не открывать — решение за Павлом.

---

## Порядок выкатки

Миграции `455_workstation_permissions.sql` и `456_workstation_registration.sql` (после вливания `main` с `454_role_permissions_own_and_templates` и PR #840 с 453; на проде до них должна стоять 454) (прод self-hosted, SSH — memory `self_hosted_supabase.md`, ledger — `prod_migration_drift_122.md`). Перед мержем ещё раз сверить номера с `origin/main` и открытыми PR.

1. **Политики с `owner_id` на проде.** До применения:
   ```sql
   select tablename, policyname, cmd, permissive from pg_policies
    where schemaname = 'public' and (qual like '%owner_id%' or with_check like '%owner_id%')
    order by 1, 2;
   ```
   Ожидаются только `accounts_select`, `accounts_update_owner`, `accounts_insert_owner` и пересоздаваемые 455 (`integration_*_owner_*`, `external_entity_links_owner_*`, `departments_select_archived_owner`, `roles_select_archived_owner`). Любая другая — разобрать до выкатки: 455 на ней упадёт целиком.
2. **455, затем 456** — каждая одной транзакцией под `supabase_admin` (своих `begin/commit` в файлах нет):
   ```bash
   psql -U supabase_admin -1 -v ON_ERROR_STOP=1 -f 455_workstation_permissions.sql
   psql -U supabase_admin -1 -v ON_ERROR_STOP=1 -f 456_workstation_registration.sql
   ```
   456 сама проверяет, что у владельца функций есть DELETE на `auth.sessions` и SELECT на `auth.refresh_tokens`/`auth.users`, иначе падает.
3. **Ledger:** `insert into supabase_migrations.schema_migrations(version, name) values ('455','workstation_permissions'), ('456','workstation_registration');`
4. **Приложение** — Coolify, вручную (мерж в `main` прод не выкатывает, memory `prod_deploy_manual.md`). До деплоя старый код работает с новой базой: права считаются по новому правилу, станций ещё нет.
5. **Настройка в интерфейсе:** у должности хостес на вкладке «Права доступа» включить «Рабочая станция → Доступ к рабочей станции» и в разделе CRM поставить «Резервы» и «Гости» на «Нет доступа» (резервы и гости — только со станции; шаблон «Хостес» из 454 их включает — после шаблона снять вручную). Затем в карточке заведения, вкладка «Рабочие станции», «Добавить станцию» и ввести код на компьютере у стойки.
6. **После выкатки:** проверить `pg_stat_statements` по `has_permission` / `ws_context` (правило станции ищет сессию по JWT на каждый вызов без кэша); включённый кэш 237 (`PGRST_DB_PRE_REQUEST`, memory `prod_perms_session_context.md`) считает его один раз на запрос.
