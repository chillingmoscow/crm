# Отметка прихода на рабочей станции — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** сотрудник отмечает приход на рабочей станции своим ПИНом; эти отметки заменяют Quick Resto как источник прихода для опозданий, «Сверки отметок», «Смены сейчас» и оплаты смены.

**Architecture:** отметка станции пишется сырой строкой в новую таблицу `public.payroll_station_marks` (запись никогда не зависит от загрузки дня) и сразу ставит сегодняшний день в пересчёт. Загрузка дня (`processPayrollDay` → `reconcileAttendance`) превращает отметки в строки табеля `payroll_attendance` с новым источником `workstation` (свой диапазон `external_id`), уход = конец смены по графику. Дальше опоздания, сверка и зарплата работают по табелю как сейчас; «Смена сейчас» дополнительно читает сырые отметки, чтобы отметка была видна сразу. Переход — версия правила источника, дата перехода — параметр миграции.

**Tech Stack:** Next.js 15 server actions, Supabase Postgres (SECURITY DEFINER, триггеры), `node:test`, SQL-тесты в `supabase/tests/`.

**Spec:** [docs/superpowers/specs/2026-11-30-station-checkin-design.md](../specs/2026-11-30-station-checkin-design.md)

## Global Constraints

- Тексты интерфейса и `raise exception` — по-русски. Ключевые тексты: «Отметить приход», «Отмечено, HH:MM, <имя>» (род: «Отмечена» для `gender = 'female'`), «Вы уже отметились в HH:MM», «Неверный ПИН», «Этот ПИН уже занят в заведении», «Отметка без смены», «Нет отметки о смене на рабочей станции», «ПИН кассы и рабочей станции — меняйте в обоих».
- ПИН — ровно 4 цифры (`^[0-9]{4}$`), тот же, что в кассе Quick Resto: сотрудник — `user_venue_roles.terminal_pin`, подменный — `payroll_employees.quickresto_pin`. Значение ПИНа не пишется в журнал и в логи.
- Источник отметок `workstation`; дата перехода — первый полный рабочий день после выкатки, передаётся в миграцию параметром; переходят только заведения с действующей (не отозванной) станцией.
- Отметка станции: идентификатор в табеле — `external_id` из своей последовательности, начиная с `9000000000000001` (QR id много меньше, графиковые < 0).
- Уход отметки = `ends_at` её смены по графику; отметка без смены — `status 'unplanned'`, `ends_at null`, `issue 'Отметка без смены'` (блокирует оплату дня до решения).
- Одна отметка на смену. Правило выбора смены (решения 01.12.2026, спека — «Решения 01.12.2026»): отмеченная смена рабочего дня ещё идёт — «Вы уже отметились в HH:MM»; иначе — самая ранняя неотмеченная опубликованная смена человека в рабочий день станции, которая ещё не кончилась (нижней границы нет); нет — «уже», если за день есть отметка, иначе отметка без смены. Непривязанная отметка относится к смене того же дня, если сделана до её конца; смена достаётся самой ранней подходящей отметке.
- Переходная неделя до `station_marks_from` = 2026-12-07: у сотрудников с источником `quickresto` в дни раньше даты перехода привязанные к смене отметки станции идут в табель рядом с Quick Resto (опоздание — по более ранней), без смены — нет; после даты перехода правило `quickresto` — только касса.
- Защита от подбора — общая с входом станции (`private.ws_pin_fail`: 5 за 15 мин → 5 мин блок).
- Миграции: по конвенциям CLAUDE.md (search_path, revoke от anon/authenticated для серверных функций, самопроверки прав, `create or replace` — тело из последней версии в main и открытых PR); номер — следующий свободный после проверки `origin/main` и открытых PR (на 30.11 последний в main — 466); применять под `supabase_admin` (функции станции принадлежат ему).
- Server actions — `actionResult` / `unwrapAction`.
- Локальная БД общая: `pnpm db:reset` не запускать; стенд — `127.0.0.1`, `TZ=UTC`; чужие dev-серверы не трогать.
- Прошлые дни (до даты перехода) не пересчитываются; `historical_through` и закрытые периоды не трогаются.

## Review Focus

1. **Отметка во время загрузки дня** (`payroll_source_days.state = 'loading'`) — отметка записывается без ошибки и попадает в табель следующей загрузкой. Тест — Task 1 (SQL) + Task 2.
2. **Совпавший ПИН у сотрудника и подменного** в одном заведении (старые данные) — отметка отказывает «У этого ПИНа несколько сотрудников — обратитесь к управляющему», ничего не пишет. Тест — Task 1.
3. **Ночная смена через полночь**: отметка в 00:30 относится к рабочему дню станции, а не к календарной дате. Тест — Task 1 (`ws_context().business_date`).
4. **Загрузка дня после перехода** не помечает отметки станции «удалёнными в Quick Resto» и не берёт отметки QR для источника `workstation`. Тест — Task 2.
5. **Подменный без отметки** — смена оплачивается по графику, штрафа «нет отметки» нет; с отметкой — опоздание считается. Тест — Task 3.

---

### Task 1: ПИН и отметка прихода в базе

**Files:**
- Create: `supabase/migrations/<N>_station_checkin_marks.sql`, `supabase/tests/station-checkin.sql`
- Modify: `src/types/database.ts` (точечно)

**Interfaces:**
- Produces:
  - `public.payroll_station_marks(id uuid pk, fact_id bigint generated always as identity (start 9000000000000001) unique, account_id, venue_id, business_date date, employee_id uuid not null, shift_id uuid null, marked_at timestamptz not null default now(), station_id uuid not null, created_by uuid null)` + FK `(account_id, venue_id, employee_id)` → `payroll_employees`, unique `(employee_id, shift_id)` where `shift_id is not null`, RLS включён, доступ только через функции.
  - `private.ws_pin_people(p_venue uuid, p_pin text) returns table(user_id uuid, employee_id uuid)` — действующие сотрудники заведения по `terminal_pin` (через `payroll_employees.local_user_id`, сотрудник без карточки зарплаты — `employee_id null`) и действующие подменные по `quickresto_pin` (`user_id null`). `private.ws_match_pin` (456) остаётся для входа, но переписывается на `ws_pin_people` (только строки с `user_id`).
  - `public.workstation_check_in(p_station uuid, p_key_hash text, p_pin text, p_ip text) returns jsonb` — только `service_role` (как `workstation_pin_login`): проверка станции и ключа, блокировка, формат, `ws_pin_people` (0 → `ws_pin_fail` + «Неверный ПИН»; >1 → `ws_pin_fail` + «У этого ПИНа несколько сотрудников — обратитесь к управляющему»; человек без карточки зарплаты → «Обратитесь к управляющему: вас нет в зарплатном учёте»), рабочий день — по станции (`crm_venue_today`), выбор смены по правилу Global Constraints, запись в `payroll_station_marks`, перевод `payroll_source_days` этого дня в `pending` (если не `loading`), журнал `payroll.attendance.checked_in` (`entity_type 'payroll_employee'`, details `{markId, shiftId, stationId}`). Возвращает `{status: 'marked'|'already', markedAt, name, gender, shiftId}`.
  - `public.workstation_check_in_self(p_user uuid, p_station uuid) returns jsonb` — только `service_role`: та же запись для вошедшего по ПИНу; ничего не делает, если у человека сегодня нет неотмеченной смены или его источник не `workstation`.
  - Триггеры уникальности ПИНа на `user_venue_roles.terminal_pin` и `payroll_employees.quickresto_pin`: новое/изменённое непустое значение не из 4 цифр → «ПИН — 4 цифры»; занятое у другого действующего сотрудника или подменного того же заведения → «Этот ПИН уже занят в заведении». Старые значения не трогаются.

- [ ] **Step 1: SQL-тест** `supabase/tests/station-checkin.sql` (стиль `workstation-home.sql`, транзакция с откатом): ПИН сотрудника со сменой → `marked`, строка с `shift_id`; повтор → `already` с тем же временем; две смены в день → вторая отметка уходит на вторую смену; без смены → `marked`, `shift_id null`; подменный по `quickresto_pin` → `marked`; неверный ПИН → «Неверный ПИН» и счётчик неудач; совпавший ПИН сотрудника и подменного (вставка в обход триггера через `session_replication_role = replica` внутри теста) → отказ без записи; отметка при `payroll_source_days.state='loading'` → `marked`, день остаётся `loading`; отметка в 00:30 → `business_date` прошлого дня; триггер ПИНа: «123» → «ПИН — 4 цифры», занятый → «Этот ПИН уже занят в заведении»; `has_function_privilege('authenticated', 'public.workstation_check_in(uuid,text,text,text)', 'execute') = false`.
- [ ] **Step 2: Прогнать — падает.** `docker exec -i <supabase_db_crm> psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/station-checkin.sql`
- [ ] **Step 3: Миграция** по интерфейсам выше, тела — по образцу `workstation_pin_login` (456).
- [ ] **Step 4: Применить локально и прогнать** этот тест + `workstation-registration.sql`, `workstation-permissions.sql`, `workstation-home.sql` — PASS.
- [ ] **Step 5: Commit** — `Рабочая станция: отметка прихода и уникальность ПИНа в базе`.

### Task 2: Отметки станции в табеле и переход с Quick Resto

**Files:**
- Create: `supabase/migrations/<N+1>_payroll_workstation_source.sql`, `supabase/tests/payroll-workstation-source.sql`
- Modify: `src/lib/payroll/attendance.ts`, `src/lib/payroll/sync.ts`, `src/lib/payroll/attendance.test.mts` (или новый `station-marks.test.mts`)

**Interfaces:**
- Consumes: `payroll_station_marks` (Task 1).
- Produces:
  - Источник `'workstation'`: в check `payroll_attendance_rules.source`, в TS-типе `AttendanceRule`, в `private.payroll_attendance_source` (по умолчанию — `'workstation'`, если `payroll_settings.station_marks_from` заведения задан и дата ≥ него, иначе `'quickresto'`), в `attendanceRuleAtDate` (тот же умолчательный расчёт; дата перехода приходит в TS из `payroll_settings`).
  - `payroll_settings.station_marks_from date null` (без UI).
  - Генерируемая `payroll_attendance.source`: `case when external_id < 0 then 'schedule' when external_id >= 9000000000000001 then 'workstation' else 'quickresto' end`.
  - `export function stationAttendance(marks: StationMark[], shifts: ShiftLite[], employees: …): AttendanceRow[]` в `attendance.ts` — строка табеля из отметки: `external_id = fact_id`, `starts_at = marked_at`, `shift_id` из отметки (если `null` — подобрать по правилу `reconcileAttendance`: пересечение / одна смена дня в пределах `SAME_DAY_GAP`), `ends_at = ends_at смены`, `status 'confirmed'`; без смены — `status 'unplanned'`, `ends_at null`, `issue 'Отметка без смены'`.
  - `reconcileAttendance` / `processPayrollDay`: для сотрудников с источником `workstation` отметки QR отбрасываются, отметки станции дня добавляются во вход `payroll_commit_day`.
  - `private.payroll_generate_discipline` (тело из 438): учитывать источник `in ('quickresto','workstation')`; подменных (`casual`) с отметкой станции — для опоздания; «нет отметки» для `workstation` — текст «Нет отметки о смене на рабочей станции»; подменным «нет отметки» не ставится.
  - `payroll_schedule_fact_guard`: строки `workstation` проходят как QR.
  - Переход: миграция принимает `-v station_marks_from=YYYY-MM-DD` (локально и в тестах — подставлять дату), ставит его заведениям с действующей станцией (`private.workstations` не `revoked`), и для их сотрудников, у которых последнее правило на эту дату — `quickresto` (явное или по умолчанию), добавляет правило `workstation` с `valid_from = station_marks_from`, `created_by null`, причиной «Переход на отметки рабочей станции». Без параметра миграция падает с понятным текстом.

- [ ] **Step 1: Тесты.** TS (`node:test`): `stationAttendance` — отметка 19:07 к смене 19:00–02:00 → `starts_at 19:07`, `ends_at 02:00`, `confirmed`; без смены → `unplanned`, `ends_at null`, issue; смена поставлена позже (shift_id в отметке null, смена дня есть) → привязка; `reconcileAttendance` с источником `workstation` отбрасывает QR-отметки. SQL (`payroll-workstation-source.sql`): `payroll_commit_day` с отметкой станции во входе не ставит ей «Отметка удалена в Quick Resto»; генерируемый `source = 'workstation'`; опоздание 12 минут по отметке станции → штраф по настройкам (`automation_key '<shift>:lateness'`); смена сотрудника `workstation` без отметки → «Нет отметки о смене на рабочей станции»; подменный без отметки → без штрафа; правило перехода создано только для заведения со станцией; `payroll_attendance_source` после даты перехода без правила → `workstation`, до — `quickresto`.
- [ ] **Step 2: Прогнать — падают.**
- [ ] **Step 3: Реализовать.** Сначала найти все тела `payroll_generate_discipline`, `payroll_schedule_fact_guard`, `payroll_attendance_source` в `origin/main` и открытых PR (правило CLAUDE.md) и брать последние.
- [ ] **Step 4: Прогнать** новые тесты и `supabase/tests/payroll*.sql`, `node scripts/test-payroll-*.mjs` из CI, `node --test` по `src/lib/payroll` — PASS.
- [ ] **Step 5: Commit** — `Зарплата: отметки рабочей станции — источник прихода вместо Quick Resto`.

### Task 3: «Отметить приход» на станции и вход с отметкой

**Files:**
- Create: `src/app/workstation/check-in-actions.ts` (или в `src/app/workstation/actions.ts`), `src/components/shared/workstation/check-in-dialog.tsx`
- Modify: `src/lib/workstation/session.ts` (вызов `workstation_check_in` со станционным ключом из cookie), `src/app/workstation/actions.ts` (`loginWithPin` → после успешного входа `workstation_check_in_self`, ошибка отметки не мешает входу), `src/components/shared/workstation/station-person.tsx` (кнопка), `supabase/migrations/<N+2>_station_home_marks.sql` (новая версия `station_home_shift` из 463: `arrivedAt` — ещё и из `payroll_station_marks`), `src/lib/home/shift-now.ts` (отметка станции = «отметился»)

**Interfaces:**
- Consumes: `workstation_check_in`, `workstation_check_in_self` (Task 1).
- Produces: `checkInWithPin(pin: string): Promise<ActionResult<{ status: "marked" | "already"; time: string; name: string; gender: string | null }>>` (fallback «Не удалось отметить приход»); `CheckInDialog` — клавиатура ПИНа из `src/app/workstation/_components/pin-pad.tsx` + `digit-cells`, ввод с физической клавиатуры, результат 3 секунды и закрытие.

- [ ] **Step 1: Тест** `src/lib/workstation/check-in-text.test.mts`: `checkInMessage({status:"marked", time:"19:52", name:"Иван", gender:"male"})` → «Отмечено, 19:52, Иван»; female → «Отмечена, 19:52, Анна»; `already` → «Вы уже отметились в 19:52».
- [ ] **Step 2: Прогнать — падает.**
- [ ] **Step 3: Реализовать.** Кнопка «Отметить приход» — в шапке бокового меню станции (`StationSidebarHeader`), в свёрнутом меню — иконка с подсказкой; на телефоне — в меню. Окно — `Dialog` по дизайн-системе. Отметка ничего не меняет во входе за станцией.
- [ ] **Step 4:** Тесты, `tsc`, `lint`; SQL-тест станции (`workstation-home.sql`) дополнить: отметка станции видна в `station_home_shift` сразу; на стенде (сессия станции): кнопка → ПИН другого сотрудника → «Отмечено…», вход хостес не изменился, в «Смене сейчас» он «Пришёл HH:MM» без ожидания; повтор → «Вы уже отметились…»; вход хостес со сменой сегодня отмечает её приход.
- [ ] **Step 5: Commit** — `Рабочая станция: «Отметить приход» и отметка при входе`.

### Task 4: ПИН в карточках и найм

**Files:**
- Modify: `src/app/(dashboard)/people/staff/[userId]/_components/staff-detail-page.tsx`, `src/app/(dashboard)/people/staff/[userId]/save-actions.ts`, `src/app/(dashboard)/people/staff/actions.ts` (`updateStaffTerminalPin`), карточка подменного (найти по `quickresto_pin` в `src/app/(dashboard)/people/`), `src/lib/payroll/casual-quickresto.ts`, `src/lib/candidates/provision.ts`, `src/lib/home/attention.ts`
- Create: `src/lib/people/pin.ts`, `src/lib/people/pin.test.mts`

**Interfaces:**
- Produces: `export function pickFreePin(taken: ReadonlySet<string>, random: () => number): string` (4 цифры, не из `taken`, не «0000»); `generateStaffPin(venueId)` server action → свободный в заведении и среди ПИНов Quick Resto; пункт «Нет ПИНа для рабочей станции: N» в «Требует внимания» (видят те, у кого `people.edit_staff`; ведёт в список сотрудников).

- [ ] **Step 1: Тест** `pin.test.mts`: `pickFreePin` не возвращает занятые и «0000», всегда 4 цифры; при 9 999 занятых бросает «Свободных ПИНов не осталось».
- [ ] **Step 2: Прогнать — падает.**
- [ ] **Step 3: Реализовать.** Поле «ПИН» (переименовать «PIN кассы»), подсказка «ПИН кассы и рабочей станции — меняйте в обоих», кнопка «Сгенерировать»; ошибки триггера показываются как есть; подменному — то же поле. Найм и подменные: свободный и в Quick Resto, и в заведении (`ws_pin_people`-эквивалент или выборка занятых).
- [ ] **Step 4:** Тесты, `tsc`, `lint`; на стенде: занятый ПИН → «Этот ПИН уже занят в заведении»; «Сгенерировать» даёт свободный; пункт «Требует внимания» показывает число без ПИНа.
- [ ] **Step 5: Commit** — `Сотрудники: ПИН кассы и станции — уникальный в заведении`.

### Task 5: «Сверка отметок», справка и документация

**Files:**
- Modify: `src/lib/home/attention.ts` (пункт «Отметка без смены: <имя>, HH:MM» — по отметкам станции без смены за прошедшие и текущий рабочие дни открытого периода, видят те, кто видит «Сверку отметок»; ведёт в `/schedule/attendance`), `src/app/(dashboard)/people/payroll/_components/attendance-review.tsx`, `src/lib/payroll/attendance-review-rows.ts` (подписи источника «Рабочая станция», «Отметка без смены» не «уже идёт в зарплату»), `docs/handbook/org/workstations.md`, справка зарплаты/сверки в `docs/handbook/`, `docs/payroll.md` (источник факта, опоздания: станция вместо Quick Resto, `station_marks_from`), `CLAUDE.md` (абзац «Рабочая станция»: отметка прихода), порядок выкатки — раздел в этом плане

- [ ] **Step 1:** Тест в `attendance-review-rows.test.mts` (если есть, иначе рядом): отметка станции без смены даёт строку «На проверке» с текстом «Отметка без смены»; тест пункта «Требует внимания» по образцу соседних тестов `attention`.
- [ ] **Step 2–3:** Реализовать подписи и справку (для пользователя, без имён таблиц).
- [ ] **Step 4:** Полный прогон: `tsc`, `lint`, `pnpm build`, `node --test` по `src/lib/workstation`, `src/lib/payroll`, `src/lib/people`, `src/lib/audit`, SQL-тесты станции и зарплаты, скрипты CI.
- [ ] **Step 5: Commit** — `Отметка прихода: сверка, справка и документация`.

## Порядок выкатки

Все пять миграций (469–473) — в одном PR с кодом (469 нельзя выкатывать без кода задачи 4: триггеры
ПИНа ломают старое сохранение «PIN кассы»). Применять под `supabase_admin`, каждую — сначала пробным
прогоном с `rollback`, потом по-настоящему; после каждой — строка в реестр
(`supabase_migrations.schema_migrations`). У 469, 471 и 473 своих `begin/commit` нет — `psql -1`
(пробный прогон — тем же потоком с `rollback;` в конце: `{ echo begin; cat 469_….sql; echo rollback; }`);
у 470 и 472 есть — **без** `-1` (пробный прогон — `sed 's/^commit;$/rollback;/' 4xx_….sql` вместо `cat`).

**Номера миграций.** PR #849 («Гости: регистрация и чеки из Quick Resto») занял 467 и 468
(`467_crm_guest_qr_stats.sql`, `468_crm_guest_qr_stats_lane.sql`), поэтому миграции этого плана
перенумерованы: в тексте плана выше (после перенумерации — 469–473) задачи называют их старыми номерами
467–471 (467→469, 468→470, 469→471, 470→472, 471→473); порядок выкатки ниже — уже по новым.
Перед мержем — сверить с `git ls-tree --name-only origin/main supabase/migrations/`.

0. **До выкатки — ПИНы.** У каждого, кто будет отмечаться (действующие сотрудники заведения со
   станцией, кроме «не участвует» и «по графику», и подменные), должен быть ПИН из 4 цифр, и ПИНы в
   заведении не должны совпадать: триггеры 469 проверяют только новые значения, а совпавший старый
   ПИН даст на станции отказ «У этого ПИНа несколько сотрудников». Проверка на проде:
   ```sql
   select uvr.venue_id, uvr.terminal_pin, count(*) from public.user_venue_roles uvr
    where uvr.status='active' and uvr.fired_at is null and uvr.terminal_pin is not null
    group by 1,2 having count(*)>1;                                  -- дубли у сотрудников
   select venue_id, quickresto_pin, count(*) from public.payroll_employees
    where active and casual and quickresto_pin is not null group by 1,2 having count(*)>1;
   select uvr.venue_id, uvr.terminal_pin from public.user_venue_roles uvr
    join public.payroll_employees e on e.venue_id=uvr.venue_id and e.active and e.casual and e.quickresto_pin=uvr.terminal_pin
    where uvr.status='active' and uvr.fired_at is null;              -- сотрудник = подменный
   ```
   Выдать недостающие можно и до выкатки (поле «PIN кассы»), после выкатки — по пункту «Нет ПИНа для
   рабочей станции» в «Требует внимания». Без ПИНа человек не отметится, и с даты перехода его смены
   получат «Нет отметки о смене на рабочей станции».
1. **469 — непосредственно перед Redeploy** (`psql -1 -U supabase_admin -v ON_ERROR_STOP=1 <
   469_station_checkin_marks.sql`), затем сразу 470, 471 и Redeploy. Пока работает старый код,
   триггеры ПИНа 469 отклоняют его сохранение «PIN кассы», старый импорт онбординга (сотрудник не
   добавится в заведение) и старый найм с ПИНом, занятым в заведении. В это окно найм, импорт
   Quick Resto и правку ПИНов не запускать.
2. **470 — переход.** Дата — **2026-12-07** (понедельник; решение Павла 01.12.2026). Выкатка —
   раньше, неделя до 07.12 — переходная (см. ниже). Дата должна быть позже текущего рабочего дня
   (рабочий день начинается в час из настроек продаж, по умолчанию 09:00) — 07.12 при выкатке
   до 06.12 это проходит. Передаётся настройкой сессии, не `-v`, — первой
   строкой того же потока, что и файл (файл не лежит в контейнере БД, поэтому не `-f <файл>`):
   ```
   { echo "set app.station_marks_from = 'ГГГГ-ММ-ДД';"; cat supabase/migrations/470_payroll_workstation_source.sql; } \
     | ssh woord-vps 'docker exec -i <контейнер БД> psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1'
   ```
   (проверено локально: настройка сессии, заданная строкой потока до `begin`, видна в блоке
   миграции). Пробный прогон — `sed 's/^commit;$/rollback;/' …470….sql` вместо `cat`.
   Без `-1` (свои `begin/commit`). Дата не позже текущего рабочего дня заведения со станцией —
   миграция падает «Нужен первый полный рабочий день». Без даты при действующей станции — тоже падает.
   Проверить: `select venue_id, station_marks_from from payroll_settings where station_marks_from is not null;`
   и правила `payroll_attendance_rules` с причиной «Переход на отметки рабочей станции».
3. **471**, затем **473** (обе `psql -1 …`). 473 — до Redeploy: новый код меняет ПИН подменного
   функцией `payroll_casual_set_pin`, старый её не зовёт.
4. **Сразу Redeploy** приложения. **Обязательно до того, как закончится первая смена дня перехода**
   (лучше — до начала этого рабочего дня): старый код не кладёт отметки станции в табель, а база (470)
   уже считает сотрудников по станции — загрузка дня старым кодом поставит всем «Нет отметки о смене
   на рабочей станции» (предупреждения/штрафы), а их опоздания не посчитаются. Если это всё же
   случилось — после Redeploy поставить эти дни в пересчёт (`update payroll_source_days set
   state='pending' where venue_id=… and business_date>=<дата перехода>`) и проверить, что
   автоштрафы «нет отметки» снялись; бонусные, уже проведённые в Quick Resto, вернуть вручную.
5. **472 — только после Redeploy** (`psql -U supabase_admin -v ON_ERROR_STOP=1 < 472_…`, без
   `-1`): старый код читает `payroll_employees` через `select("*")` пользовательским клиентом —
   «Зарплата» сломается, пока не выкачен новый.
6. **Переходная неделя (от выкатки до 06.12 включительно).** Сотрудники отмечаются и на кассе
   Quick Resto, и на станции (вход хостес по ПИНу тоже отмечает). Приход пока по Quick Resto:
   загрузка дня кладёт в табель и отметки станции, привязанные к смене, — опоздание по более
   ранней из двух, «нет отметки» только без обеих, смена оплачивается один раз; отметки станции
   без смены в табель не идут и оплату не держат. Проверить за пару дней: в «Сверке отметок» у
   смен пары «Quick Resto + рабочая станция», в журнале начислений опоздания по более ранней;
   кто отмечается только на кассе — к 07.12 приучить к станции.
7. **В день перехода (07.12)** на станции: «Отметить приход» своим ПИНом → «Отмечено, HH:MM, имя», в «Смене
   сейчас» «Пришёл HH:MM» сразу; повтор → «Вы уже отметились в HH:MM». После загрузки дня — в «Сверке
   отметок» под должностью «рабочая станция», опоздание по отметке в журнале начислений; отметка без
   смены — в «Требует внимания».

8. **Уборка после перехода (запланирована на 07.12, после первой загрузки дня по станции).**
   Делать, только если к этому времени не осталось заведений без станции (иначе их приход всё
   ещё из Quick Resto). Кандидаты — получение отметок Quick Resto, которое станет мёртвым:
   - `src/lib/payroll/source.ts` — запрос `personnel.salary.workshift/select` (отметки кассы) в
     `readPayrollDay`; продажи, касса и начисления остаются;
   - `src/lib/payroll/sync.ts` — фильтр и разбор `source.attendance` (`rows`, `own`,
     `crossBoundary`, `reconcileBoundaryClocks`, `cross_boundary_ids`), заведение участников
     Quick Resto из отметок (`payroll_employees` insert/связка по `external_entity_links`),
     `payrollFactRows`;
   - `src/lib/payroll/attendance.ts` — ветка отметок Quick Resto в `reconcileAttendance`,
     `reconcileBoundaryClocks`, `payrollFactRows`, `SAME_DAY_GAP`, `clocksOnPayrollShifts`
     (условие `quickresto_id`), переходная ветка `stationAttendance` для `quickresto` и
     `withoutDuplicateStationFacts` (после того как переходные дни закроются в закрытом месяце);
   - `private.payroll_generate_discipline` — ветка `quickresto` (текст «Нет отметки о смене Quick
     Resto», условие `e.quickresto_id is not null` для подменных), штраф «Не закрыта
     персональная смена» (`unclosed_*` — у станции смена всегда закрыта) и его настройки в
     `discipline-settings.tsx`;
   - `private.payroll_schedule_fact_guard` — ветки «Отметка удалена в Quick Resto» для QR-строк;
   - тексты «Сверки отметок» про Quick Resto (`attendance-review-rows.ts`: «Смена в Quick Resto не
     закрыта», «Сотрудник Quick Resto не связан», «Без графика»), подпись «В Quick Resto нет
     отметки выхода», справка `attendance-help.tsx`;
   - источник «Отметки Quick Resto» в «Учёт выходов» (`payroll_set_attendance_source`,
     `employee-pay-conditions.tsx`, `staff-pay-sheet.tsx`) и умолчание `quickresto` в
     `payroll_attendance_source` / `attendanceSourceAtDate`, `payroll_hire_attendance_rules`;
   - «на смене» по открытым отметкам кассы — `src/lib/people/staff-presence-server.ts`
     (`ends_at is null`: строки станции всегда закрыты);
   - скрипты: `scripts/probe-payroll-quickresto.mjs` (проба workshift); проверить
     `scripts/test-payroll.mjs` (фикстуры отметок кассы) и `scripts/payroll-worker.mjs`
     (воркер остаётся: он грузит продажи и начисления);
   - `payroll_attendance.source = 'quickresto'` и старые строки табеля не трогать: прошлые месяцы
     посчитаны по ним.
   Крон `payroll` (`/api/cron/payroll`, `crm-payroll-*.sh`) остаётся — он считает начисления, не
   только отметки.

**Станция появилась в заведении позже** (после 470) — перевести его вручную тем же переходом, под
`supabase_admin` (берёт только заведения с действующей станцией и без даты перехода; дата — позже
`business_day`; правило «Quick Resto», уже стоящее у сотрудника на дату после перехода, перекрывает
правилом станции на ту же дату — иначе с неё приход снова считался бы по кассе). Передеплоить
приложение не нужно: загрузка дня читает дату из настроек.
```
psql -U supabase_admin -v ON_ERROR_STOP=1 -c "
  select private.crm_venue_today(venue_id) as business_day, venue_id
    from private.workstations where status <> 'revoked';          -- дата — позже business_day
  select private.payroll_switch_to_station_marks('ГГГГ-ММ-ДД');    -- сколько правил добавлено"
```
ПИНы этого заведения — проверить заранее, как в шаге 0.
