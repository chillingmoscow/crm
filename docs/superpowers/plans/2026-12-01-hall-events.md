# «Резервы»: мероприятия, неделя/месяц, кальян, открытые заказы, день рождения — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** мероприятия на несколько столов с «Условиями», вид «Неделя / Месяц», кальян к приходу с напоминанием на станции, открытые заказы Quick Resto на столах с подсказкой «это резерв?», удаление резерва, ввод числа гостей с клавиатуры, закреплённая «⋯» и день рождения сотрудника на станции и главной.

**Architecture:** мероприятие — обычный резерв на 2+ стола (не посадка без резерва); признак выводится из числа текущих столов, условия — колонка `reservations.event_terms`, правится новым действием `terms` той же `crm_reservation_command`. Открытые заказы читает один серверный шаг обработчика `/api/cron/sales-shifts` (не полоса) — два опроса за тик, запись в `public.venue_table_orders` только при изменении; экраны узнают через живую подписку «Резервов» и пульс станции. Напоминания станции (кальян, «это резерв?») — одна функция `crm_hall_alerts` и плашки в оболочке станции; день рождения — только признак `birthday` из базы.

**Tech Stack:** Next.js 15 (server actions + `actionResult`), Supabase Postgres (plpgsql, RLS, realtime), zod, `node:test` (`*.test.mts`), SQL-тесты `supabase/tests/*.sql`, shadcn/ui, `canvas-confetti` (`src/lib/celebrate.ts`), WebAudio (`src/lib/workstation/check-in-sound.ts`).

**Spec:** [docs/superpowers/specs/2026-12-01-hall-events-design.md](../specs/2026-12-01-hall-events-design.md) — пп. 1–9.

## Global Constraints

- Тексты по-русски, в «Резервах» — «резерв», не «бронь» (и в новых `raise exception`); тексты `raise exception` — по-русски (их показывают `actionResult`/`errorText`).
- Миграции: номера 481–487 по порядку задач; перед мержем перепроверить `git ls-tree --name-only origin/main supabase/migrations/ | tail -1` и миграции открытых PR (на 01.12 в main последняя — 480 (`crm_guest_checks`, #858; функций «Резервов» не трогает)) и перенумеровать при сдвиге.
- `create or replace` — тело из последней версии в main и открытых PR: `crm_reservation_command` — 479, `crm_hall_day` — 453, `workstation_check_in` — 474, `workstation_check_in_self` — 469, `station_home_shift` — 471; внутри ветки — из предыдущей задачи (481 → 485 для `crm_hall_day`, 484 → 486 для `crm_hall_alerts`). Первой строкой комментария миграции указать, откуда тело.
- В каждой функции `set search_path = public, pg_catalog`; SECURITY DEFINER только для сервера — `revoke … from public, anon, authenticated` и `grant … to service_role`; каждая миграция с GRANT/REVOKE проверяет результат (`has_function_privilege`/`has_column_privilege` → `raise exception`), как 453/474.
- Новая колонка `reservations` читаема пользователем только после `grant select(<колонка>) on public.reservations to authenticated` в той же миграции (как `auto_finished` в 453).
- Журнал пишет только база/сервер; на команду — одна строка; код `crm.reservation.<глагол>`, у нового глагола — фраза в `src/lib/audit/crm-hall-text.ts`.
- Действие из браузера — через `actionResult(fn, "<русский fallback>")`; в «Резервах» клиент берёт действия из `hall-actions.ts` (`track(deploySafe(...))`); новая пишущая форма — правила деплоя из CLAUDE.md (черновик `useDeployDraft`, ключ запроса на открытую форму).
- Подтверждения — только `ConfirmDialog`/`useConfirm` с тоном по смыслу; токены, отступы, бейджи — по `docs/design-system.md`; движение — `docs/motion.md`, с `prefers-reduced-motion`.
- Карточки столов одной высоты, без кнопок при наведении; действия резерва — общий набор `action-menu.tsx`; своё меню по правой кнопке вызывает `preventDefault()`.
- Дата рождения сотрудника из базы наружу не уходит — только `birthday: boolean`; 29 февраля в невисокосный год празднуем 28-го.
- Ответ Quick Resto медленный или пустой после долгого ожидания — состояние столов не меняем; 429 — общая пауза `sales_settings.provider_retry_at`; крон хоста не меняем.
- Новые RPC вызывать через `asLooseDb(...)` (полный `pnpm regen:types` не гонять — CLAUDE.md о затирании чужих типов).
- Локальная БД общая с другими сессиями: без `pnpm db:reset`; миграции накатывать `psql "postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -1 -f <файл>`, SQL-тесты — `psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f supabase/tests/<файл>.sql` (всё откатывается). Перед тестом проверить, что свои функции не перезаписаны чужой сессией.
- Перед push: `pnpm exec tsc --noEmit`, `pnpm lint`, `node --test --experimental-strip-types "src/lib/hall/*.test.mts" "src/lib/audit/*.test.mts" "src/lib/workstation/*.test.mts" "src/lib/home/*.test.mts"`.

## Review Focus

1. **Quick Resto отвечает ~15 с пустым списком при открытых заказах** — столы не освобождаются, через 3 мин сбоев появляется «касса не отвечает с HH:MM» (тест `trustOpenOrders` в Task 6 и SQL: `p_ok=false` не трогает строки).
2. **Мероприятие с VIP-столом пересадили на один VIP-стол (или наоборот)** — автодепозит появляется заново по расчёту, условия мероприятия не превращаются в депозит одиночного резерва (SQL-тест Task 1).
3. **В поле числа гостей стёрли всё, ввели 0, 999 или буквы** — поле не ломается, при уходе из поля — 1…максимум (тест `parsePartyInput` в Task 4).
4. **Кальян: гость уже сел, резерв отменён или перенесён на другой день** — напоминания нет; «Передал(а)» на одной станции убирает его на всех (SQL-тест Task 5).
5. **Заказ на столе без связи с Quick Resto или на архивном столе, заказ без стола (с собой)** — пропускается без ошибки шага (тесты `parseOpenOrders` и SQL Task 6).

---

### Task 1: Мероприятия — база (миграция 481)

**Files:**
- Create: `supabase/migrations/481_hall_events.sql`
- Create: `supabase/tests/hall-events.sql`
- Modify: `src/lib/hall/schema.ts`, `src/lib/hall/schema.test.mts`
- Create: `src/lib/hall/event.ts`, `src/lib/hall/event.test.mts`
- Modify: `src/lib/hall/map.ts` (`HallDayReservation.eventTerms`), `src/lib/audit/crm-hall-text.ts`, `src/lib/audit/crm-hall-text.test.mts`

**Interfaces:**
- Produces (SQL):
  - `reservations.party_size` — check `between 1 and 500` (вместо 1..60); колонка `reservations.event_terms jsonb` (`{deposit, prepayment, note, changedBy, changedById, changedAt}`, все суммы — number|null), `grant select(event_terms)`.
  - `private.crm_reservation_is_event(p_channel text, p_tables integer) returns boolean immutable` — `p_channel <> 'walk_in' and p_tables >= 2`.
  - `private.crm_hall_table_ids(jsonb)` — без верхней границы 8 (только «массив из ≥1 uuid»; размер ограничен 20 000 байт ввода команды).
  - `crm_reservation_command`: новое действие `terms` (вход `{deposit?, prepayment?, note?}`), верх числа гостей — 500 у мероприятия, 60 иначе; у мероприятия `deposit` всегда `null` (автодепозит VIP не считается), действие `deposit` у мероприятия отказывает.
  - `crm_hall_day` отдаёт у резерва `eventTerms` (`event_terms - 'changedById'`).
- Produces (TS): `isEvent(r: { channel: Channel; tableIds: readonly string[] }): boolean`; `type EventTerms = { deposit: number | null; prepayment: number | null; note: string | null; changedBy: string | null; changedAt: string | null }`; `HallDayReservation.eventTerms: EventTerms | null`; `ReservationAction` + `"terms"`; `MAX_PARTY_SINGLE = 60`, `MAX_PARTY_EVENT = 500` (в `event.ts`).

- [ ] **Step 1: SQL-тест.** `supabase/tests/hall-events.sql` по образцу `supabase/tests/hall-reservations.sql` (владелец из seed, свой зал, 10 столов `EV1…EV10`, `EV9`/`EV10` — VIP с `vip_hour_price=1000`, хелпер `pg_temp.cmd`). Проверки (`raise exception` при расхождении):
  - `create` на 9 столов проходит; `event_terms` пусто, `deposit is null` даже с VIP-столом в наборе;
  - `create` на 1 стол с `partySize=61` → «Проверьте число гостей»; на 2 стола с `partySize=200` — проходит, с `501` — «Проверьте число гостей»;
  - `terms` `{deposit:30000, prepayment:10000, note:'Банкет'}` у мероприятия → `event_terms` записан, журнал `crm.reservation.updated` с `fields` = `["event_terms"]`, `after.event_terms.prepayment = 10000`;
  - `terms` у резерва на 1 стол → «Условия есть только у мероприятия — резерва на несколько столов»;
  - `deposit` у мероприятия → «У мероприятия депозит указывается в «Условиях»»;
  - `move` мероприятия (200 гостей) на один стол → «Для одного стола — не больше 60 гостей»; мероприятия на 4 гостя на один VIP-стол → `deposit.calculated = 1000 × часы`;
  - `walk_in` на 2 стола — не мероприятие: `partySize=61` отказ.
- [ ] **Step 2: Прогнать — падает** (нет колонки/действия). Run: `psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f supabase/tests/hall-events.sql` → ERROR.
- [ ] **Step 3: Миграция 481.** Тело `crm_reservation_command` — из 479; изменения:
  - в проверке действия и в выборе права добавить `terms` (право `crm.manage_reservations`);
  - число гостей разбирать после окончательного `tables`: `private.crm_hall_int(i,'partySize',1,case when private.crm_reservation_is_event(<канал>,cardinality(tables)) then 500 else 60 end,'Проверьте число гостей')`; после ветвей `case` — общая проверка `if not private.crm_reservation_is_event(n.channel,cardinality(tables)) and n.party_size>60 then raise exception 'Для одного стола — не больше 60 гостей'`;
  - `when 'terms'`: ключи только `deposit`, `prepayment`, `note`; суммы — number или null, `0…100000000`, не больше 2 знаков («Проверьте сумму»); `note` — `crm_hall_text(…,500,'Комментарий слишком длинный')`; состояние `booked|seated`, иначе «Резерв уже закрыт»; `n.event_terms := coalesce(r.event_terms,'{}') || <переданные ключи> || {changedBy, changedById, changedAt}`;
  - `when 'deposit'`: если мероприятие — исключение (текст выше);
  - пересчёт депозита: `dep := case when private.crm_reservation_is_event(r.channel,cardinality(tables)) then null else private.crm_reservation_deposit(…) end`;
  - `update public.reservations set … event_terms=n.event_terms …`.
  - `crm_hall_day` — тело из 453 + `'eventTerms', rs.event_terms-'changedById'`.
  - Проверки прав в конце (как 453/479). Шапка: «Прод: под supabase_admin».
- [ ] **Step 4: Накатить и прогнать SQL-тест — PASS**, затем ещё раз `supabase/tests/hall-reservations.sql` и `hall-autoclose.sql` — PASS (ничего старого не сломали).
- [ ] **Step 5: TS-тесты (падают).** `event.test.mts`: `isEvent({channel:"call",tableIds:["a","b"]}) === true`, `walk_in` на 2 — `false`, 1 стол — `false`. `schema.test.mts`: `create` с 9 `tableIds` проходит; `partySize: 500` проходит, `501` — «Проверьте число гостей»; `terms` `{prepayment: 10000, note: null}` проходит, `{prepayment: -1}` — «Проверьте сумму», лишний ключ — отказ. `crm-hall-text.test.mts`: `reservationPhrase("crm.reservation.updated", {fields:["event_terms"], before:{event_terms:{prepayment:0}}, after:{event_terms:{prepayment:10000,deposit:30000}}})` → строки содержат `"Предоплата: 0 ₽ → 10 000 ₽"` и `"Депозит мероприятия: 30 000 ₽"` (формат сумм — существующий `rub()`), подпись поля — «условия мероприятия».
- [ ] **Step 6: Реализация TS** — `event.ts`, `schema.ts` (`tableIds` без `.max(8)`, `partySize.max(500)`, `terms: z.object({ deposit: money.nullable().optional(), prepayment: money.nullable().optional(), note: z.string().max(500, "Комментарий слишком длинный").nullable().optional() }).strict()`, `money = z.number({message:"Проверьте сумму"}).min(0,"Проверьте сумму").max(100000000,"Проверьте сумму")`), `map.ts` (разбор `eventTerms`), `crm-hall-text.ts` (`RESERVATION_FIELDS.event_terms`, строки предоплаты/депозита/комментария в ветке `updated`).
- [ ] **Step 7: Run** `node --test --experimental-strip-types src/lib/hall/event.test.mts src/lib/hall/schema.test.mts src/lib/audit/crm-hall-text.test.mts` → PASS; `pnpm exec tsc --noEmit` → без ошибок.
- [ ] **Step 8: Commit** `git commit -m "Мероприятия: резерв на несколько столов, условия, до 500 гостей (481)"`.

### Task 2: Мероприятия — экран

**Files:**
- Modify: `src/lib/hall/booking.ts`, `src/lib/hall/booking.test.mts` (правила выбора, группировка)
- Modify: `src/app/(dashboard)/crm/hall/_components/booking-step-tables.tsx`, `booking-drawer.tsx`, `booking-step-details.tsx`, `reservation-edit.tsx`, `reservation-view.tsx`, `table-card.tsx`, `reservations-view.tsx`, `timeline-view.tsx`, `hall-help.tsx`

**Interfaces:**
- Consumes: `isEvent`, `EventTerms`, `MAX_PARTY_SINGLE`, действие `terms` (Task 1).
- Produces:
  - `selectableIds(r: TableRanking): Set<string>` — теперь все строки `fit`, пар и `unfit` с `reason !== "busy"` (занятые не выбираются никогда); `keepSelection` снимает только ставшие занятыми.
  - `selectionProblem(selected: HallTable[], r: TableRanking, partySize: number): string | null`.
  - `groupByHall<T extends { table: HallTable }>(rows: T[], halls: { id: string; name: string; sortOrder: number }[]): { hall: { id: string; name: string }; rows: T[] }[]` — порядок залов по `sortOrder`, пустые залы не отдаются.
  - `EventTermsDraft = { deposit: string; prepayment: string; note: string }` и `eventTermsInput(d: EventTermsDraft): { deposit: number | null; prepayment: number | null; note: string | null } | null` (null — неверная сумма) в `src/lib/hall/event.ts`.

- [ ] **Step 1: Тесты (падают)** в `booking.test.mts` / `event.test.mts`:
  - `selectableIds` включает стол с `reason:"small"` и не включает `reason:"busy"`;
  - `selectionProblem([], …)` → `"Выберите стол"`; один стол из `unfit` (`small`) → `"Стол 10 не подходит — выберите другой или добавьте ещё столы"`; два стола `maxGuests` 4+4 при 9 гостях → `"За выбранными столами 8 мест — гостей больше"`; два стола 4+4 при 3 гостях (оба «не подходят» как большие) → `null`; один `fit` → `null`;
  - `groupByHall` раскладывает строки двух залов в порядке `sortOrder`;
  - `eventTermsInput({deposit:"",prepayment:"10 000",note:" "})` → `{deposit:null,prepayment:10000,note:null}`; `"абв"` → `null`.
- [ ] **Step 2: Run** `node --test --experimental-strip-types src/lib/hall/booking.test.mts src/lib/hall/event.test.mts` → FAIL.
- [ ] **Step 3: Реализация функций** в `booking.ts` / `event.ts` по интерфейсам выше (сумма — `maxGuests` выбранных столов).
- [ ] **Step 4: Run** те же тесты → PASS.
- [ ] **Step 5: Шаг «Стол».** `BookingStepTables`: подходящие и «Не подходят» — подгруппы по залам (`groupByHall`, подпись зала — как `DrawerSection`-подзаголовок по DS); строки `unfit` без `busy` кликабельны (`onToggle`), занятые — без чекбокса, как сейчас; при 2+ выбранных над кнопкой — бейдж «Мероприятие» и подпись «N столов · M мест»; `selectionProblem` — текст ошибки, кнопка «Создать» недоступна. Галочки «Весь зал» нет. `booking-drawer.tsx`: «Создать» блокируется `selectionProblem`.
- [ ] **Step 6: «Условия».** `booking-step-details.tsx`: при `isEvent` вместо `DepositSection` — `DrawerSection title="Условия"` с полями «Депозит, ₽», «Предоплата, ₽», «Комментарий к условиям» (все пустые по умолчанию, подпись под предоплатой: «Только пометка — в счёт не уходит»). `booking-drawer.tsx` `finish()`: непустые условия → `reservationCommand("terms", { id, revision, request: requestFor(\`terms:${id}:${revision}:${json}\`), input })` после `details`; черновик формы (`useDeployDraft`) хранит и условия. `reservation-edit.tsx`: у мероприятия — тот же блок «Условия», шлёт `terms` только изменённые поля. `reservation-view.tsx`: у мероприятия строка «Условия»: «Депозит 30 000 ₽ · предоплата 10 000 ₽ · Банкет», автодепозит VIP не показывается.
- [ ] **Step 7: Пометка «Мероприятие»** — `StatusBadge` нейтрального тона рядом с именем гостя: карточка стола (`table-card.tsx`, без изменения высоты — в существующей строке гостя), строка «Списка» (`reservations-view.tsx`), плашка «Таймлайна» (`timeline-view.tsx`, на каждом столе мероприятия). Справка `hall-help.tsx`: абзац «Мероприятие — резерв на несколько столов…».
- [ ] **Step 8: Проверка на стенде** (`pnpm dev`, 127.0.0.1, TZ=UTC): весь Малый зал на 3 гостя выбирается, «Условия» сохраняются, в журнале «Предоплата: 0 ₽ → 10 000 ₽»; занятый стол не выбирается; один «маленький» стол — текст ошибки.
- [ ] **Step 9: Run** `pnpm exec tsc --noEmit && pnpm lint` → чисто. **Commit** `"Мероприятия: выбор столов по залам, «Условия», пометка на экране"`.

### Task 3: Вид «Неделя / Месяц» (миграция 482)

**Files:**
- Create: `supabase/migrations/482_hall_range.sql`; extend `supabase/tests/hall-events.sql` (раздел «Неделя / Месяц»)
- Create: `src/lib/hall/calendar.ts`, `src/lib/hall/calendar.test.mts`
- Create: `src/app/(dashboard)/crm/hall/_components/calendar-view.tsx`
- Modify: `src/app/(dashboard)/crm/hall/actions.ts` (`loadHallRange`), `hall-actions.ts`, `hall-context.tsx` (`HALL_VIEWS` + `"calendar"`), `hall-client.tsx` (вкладка), `hall-header.tsx` (шаг стрелок неделя/месяц), `src/lib/hall/view-prefs.ts` (режим `week|month` в cookie)

**Interfaces:**
- Produces (SQL): `public.crm_hall_range(p_venue uuid, p_from date, p_to date) returns jsonb` — право `crm.view_reservations` (`crm_hall_access`), период не длиннее 42 дней и `p_from <= p_to`, иначе «Проверьте период»; массив дней с резервами: `{date, count, guests, events, first: [{time: 'HH:MM', name: text|null, event: boolean}] (до 3, по началу)}`; считаются как в `crm_hall_month_load`: не `voided`, не `walk_in`, `state in (booked, seated, finished)`; имя — `private.crm_guest_name`.
- Produces (TS): `loadHallRange(from: string, to: string): Promise<ActionResult<HallRangeDay[]>>`; `type HallRangeDay = { date: string; count: number; guests: number; events: number; first: { time: string; name: string | null; event: boolean }[] }`; `calendarRange(mode: "week" | "month", date: string): { from: string; to: string }` (неделя — пн–вс с этой датой; месяц — сетка `monthCells`, от первого пн до последнего вс); `dayLoadText(d: HallRangeDay): string` → `"5 резервов · 23 гостя"`.

- [ ] **Step 1: Тесты (падают).** `calendar.test.mts`: `calendarRange("week","2026-12-03")` → `{from:"2026-11-30",to:"2026-12-06"}`; `calendarRange("month","2026-12-15")` → `{from:"2026-11-30",to:"2027-01-03"}`; `dayLoadText({count:1,guests:2,…})` → `"1 резерв · 2 гостя"`. SQL: `crm_hall_range` за неделю отдаёт день с мероприятием (`events=1`, `first[0].event=true`), отменённый не считается, 43 дня → «Проверьте период», пользователь без `crm.view_reservations` → «Нет доступа к залу».
- [ ] **Step 2: Run** `node --test --experimental-strip-types src/lib/hall/calendar.test.mts` и SQL-тест → FAIL.
- [ ] **Step 3: Миграция 482** + `calendar.ts` + `loadHallRange` (`actionResult(…, "Не удалось загрузить резервы за период")`) + `hall-actions.ts` (`track(server.loadHallRange)`).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Экран.** Вкладка «Неделя / Месяц» (после «Таймлайна»); внутри — переключатель «Неделя» | «Месяц» (как переключатели вида DS), стрелки шапки двигают на неделю/месяц. Ячейка дня: число дня, `dayLoadText`, до трёх строк «19:30 Анастасия» (у мероприятия — значок и «Мероприятие»), «ещё N», если резервов больше; сегодня выделено как в календаре брони. Клик по дню — эта дата и вид «Столы». Данные перечитываются при открытии, смене периода и обновлении дня (`use-hall-day`). На телефоне месяц — список дней с резервами (`docs/mobile-web.md`).
- [ ] **Step 6: Стенд + `pnpm exec tsc --noEmit && pnpm lint`. Commit** `"«Резервы»: вид «Неделя / Месяц» (482)"`.

### Task 4: Мелочи «Резервов»: следующий резерв из карточки, закреплённая «⋯», удаление резерва (483), ввод числа гостей

**Files:**
- Create: `supabase/migrations/483_reservation_delete.sql`, `supabase/tests/hall-reservation-delete.sql`
- Create: `src/components/crm/party-size-input.tsx`, `src/lib/hall/party.ts`, `src/lib/hall/party.test.mts`
- Modify: `table-card.tsx` (`NextLine`), `src/components/shared/table/data-table.tsx` (+ `data-table.module.css`), `reservations-view.tsx`, `action-menu.tsx`, `hall-context.tsx` (`canDelete`), `src/app/(dashboard)/crm/hall/page.tsx`, `actions.ts`, `hall-actions.ts`, `booking-step-when.tsx`, `seat-popover.tsx`, `reservation-edit.tsx`, `src/lib/audit/crm-hall-text.ts` (+ test), `src/app/(dashboard)/people/roles/[roleId]/_components/permission-modules.ts` (+ test), `docs/design-system.md` (закреплённая колонка управления)

**Interfaces:**
- Produces (SQL): право `crm.delete_reservations` («Удалять резервы», модуль `crm`, не `station_only`), выдано только системной роли `owner`; `public.crm_reservation_delete(p_venue uuid, p_id uuid, p_revision integer) returns jsonb` (`{id}`): заведение — `crm_hall_access(p_venue,'crm.view_reservations')`, затем `has_permission('crm.delete_reservations')` иначе «Нет права удалять резервы»; без проверки устройства (удаляет владелец со своего браузера); ревизия — «Резерв уже изменился. Обновите зал»; журнал `crm.reservation.deleted` с `{date, start, end, tables, guest, partySize, state}`; `delete from public.reservations` (столы и ключи запросов уходят каскадом).
- Produces (TS): `deleteReservation(id: string, revision: number): Promise<ActionResult<{ id: string }>>`; `HallContextValue.canDelete: boolean` (из `getCachedPermissions` в `page.tsx`); `DataTable` prop `stickyControls?: boolean` — колонки из `controlColumns` закреплены справа (`position: sticky; right: 0`, фон строки/шапки, тень-разделитель при прокрутке); `parsePartyInput(text: string, max: number): number | null`, `<PartySizeInput value max onChange />`.

- [ ] **Step 1: Тесты (падают).** `party.test.mts`: `parsePartyInput("",500)` → `null`; `"0"` → `1`; `"12"` → `12`; `"999"` → `500`; `"1а"` → `null`. `crm-hall-text.test.mts`: `reservationPhrase("crm.reservation.deleted", {guest:"Анастасия",date:"2026-12-01",start:"19:30",end:"22:30",tables:["8"]})` → текст `"удалил(а) резерв"`, строка `"Анастасия · 1 декабря, 19:30–22:30 · стол 8"`. `permission-modules.test.mts`: `crm.delete_reservations` в блоке резервов. SQL `hall-reservation-delete.sql`: владелец удаляет сидящий резерв → строк `reservations`/`reservation_tables` нет, одна строка журнала `crm.reservation.deleted`; статистика гостя (`crm_guest_stats`) без визита; сотрудник с `crm.manage_reservations` без нового права → «Нет права удалять резервы»; устаревшая ревизия → отказ; `has_function_privilege('anon', …)` — false.
- [ ] **Step 2: Run** `node --test --experimental-strip-types src/lib/hall/party.test.mts src/lib/audit/crm-hall-text.test.mts "src/app/(dashboard)/people/roles/[roleId]/_components/permission-modules.test.mts"` и SQL → FAIL.
- [ ] **Step 3: Реализация:** миграция 483 (право + выдача `owner` + функция + проверки), `CRM_RESERVATION_VERBS` + `"deleted"` и фраза, `permission-modules.ts` `{ id: "delete", description: "Удаляет резервы без следа у гостя (для тестов)", add: ["crm.delete_reservations"] }`, `party.ts`, `deleteReservation` (`actionResult(…, "Не удалось удалить резерв")`), `hall-actions.ts` `track(deploySafe(server.deleteReservation))`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: UI.**
  - `NextLine` — кнопка (вся строка), нажатие → `selectReservation(r.id)`, `stop(...)` чтобы не срабатывал клик карточки; фокус и `hover:text-brand` как у имени гостя.
  - `action-menu.tsx`: при `canDelete` — последним пунктом «Удалить резерв» (`Trash2`, `destructive`, `separatorBefore`) для любого состояния; `useConfirm` тон `danger`: заголовок «Удалить резерв?», текст «Резерв {имя} на {HH:MM} · {столы} удалится совсем: его не будет в истории и статистике гостя. В журнале событий останется запись об удалении.», кнопка «Удалить»; после — `toast.success("Резерв удалён")`.
  - `reservations-view.tsx` — `stickyControls`; `docs/design-system.md` — строка про закреплённую колонку «⋯».
  - `PartySizeInput`: цифра между «−» и «+» — `<input inputMode="numeric">` (16px на телефоне), набор — `parsePartyInput`, пустое при уходе из поля → прежнее значение; в `booking-step-when.tsx` `max = MAX_PARTY_EVENT`, в `seat-popover.tsx` — `MAX_PARTY_SINGLE`, в `reservation-edit.tsx` — `isEvent ? 500 : 60`.
- [ ] **Step 6: Стенд:** «Резерв в 17:40 · Анастасия, 3 гостя» открывает резерв; узкое окно + расширенные колонки — «⋯» видна; удаление из «⋯» у владельца, у сотрудника пункта нет, на станции нет. `pnpm exec tsc --noEmit && pnpm lint`.
- [ ] **Step 7: Commit** `"«Резервы»: резерв из карточки, закреплённая «⋯», удаление резерва (483), ввод числа гостей"`.

### Task 5: Кальян к приходу и напоминания станции (миграция 484)

**Files:**
- Create: `supabase/migrations/484_station_hall_alerts.sql`, `supabase/tests/station-hall-alerts.sql`
- Create: `src/lib/hall/alerts.ts`, `src/lib/hall/alerts.test.mts`, `src/components/shared/workstation/station-hall-alerts.tsx`
- Modify: `booking-step-details.tsx`, `booking-drawer.tsx`, `reservation-view.tsx`, `src/app/(dashboard)/station/actions.ts`, `src/app/(dashboard)/layout.tsx` (смонтировать в сессии станции рядом с `StationPresence`)

**Interfaces:**
- Produces (SQL): `private.crm_hall_alert_acks(id uuid pk, account_id, venue_id, reservation_id, kind text check in ('hookah','order_match'), order_id bigint, acked_by uuid, acked_at timestamptz)`, уникальность `(reservation_id, kind, coalesce(order_id,0))`, FK `(account_id, reservation_id)` → `reservations` on delete cascade, индекс `(account_id, venue_id)`.
  - `public.crm_hall_alerts(p_venue uuid) returns jsonb` → `{hookah: [...], matches: []}` (`matches` заполнит Task 7); право `crm.view_reservations`. Кальян: резервы сегодняшнего рабочего дня, `state='booked'`, не `voided`, `hookah->>'prepare'='true'`, `now() >= starts_at - 15 min`, `now() < starts_at + duration`, нет подтверждения `hookah`; поля `{reservationId, time: 'HH:MM', guest: text|null, tables: [code], mix: text|null}`.
  - `public.crm_hall_alert_ack(p_venue uuid, p_reservation uuid, p_kind text, p_order bigint default null) returns void` — право `crm.manage_reservations`; повтор не ошибка; после записи — `private.station_pulse_send(p_venue, 'reservations')`.
- Produces (TS): `type HallAlerts = { hookah: HookahAlert[]; matches: OrderMatchAlert[] }`; `parseHallAlerts(raw: unknown): HallAlerts`; `hookahAlertText(a: HookahAlert): string`; server actions в `station/actions.ts`: `loadHallAlerts(): Promise<ActionResult<HallAlerts>>`, `ackHallAlert(reservationId: string, kind: "hookah" | "order_match", orderId?: number): Promise<ActionResult>`; компонент `<StationHallAlerts venueId />`.

- [ ] **Step 1: Тесты (падают).** `alerts.test.mts`: `hookahAlertText({time:"19:30",guest:"Анастасия Петрова",tables:["8"],mix:"двойное яблоко"})` → `"Приготовить кальян к 19:30 — Анастасия, стол 8 · двойное яблоко"`; без `mix` — без хвоста « · …»; два стола — «столы 8, 9»; гость `null` — «без имени». SQL: резерв через 10 мин с кальяном → в `hookah`; через 20 мин → нет; создан за 5 мин до начала → сразу есть; после `seat` → нет; после `cancel` → нет; перенесён на завтра → нет; после `crm_hall_alert_ack` → нет; без кальяна → нет; ack без `crm.manage_reservations` → отказ (текст `crm_hall_access`, 432); права `anon` нет.
- [ ] **Step 2: Run** `node --test --experimental-strip-types src/lib/hall/alerts.test.mts` и SQL → FAIL.
- [ ] **Step 3: Реализация** миграции 484 (с проверками прав) и `alerts.ts`, server actions (`actionResult(…, "Не удалось загрузить напоминания")` / `"Не удалось отметить"`).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Комментарий к кальяну.** `DetailsValue.hookahMix: string`; при включённом «Кальян к приходу» под «На выбор мастера» — поле «Что приготовить» (необязательно, до 200 символов, плейсхолдер «Например, вкус или крепость»); `finish()` шлёт `hookah: { prepare: true, mix: hookahMix.trim() || null }`; `reservation-view.tsx` уже показывает `mix ?? "На выбор мастера"`.
- [ ] **Step 6: Плашки станции.** `StationHallAlerts` только в сессии станции: читает `loadHallAlerts` при монтировании, на пульс раздела `reservations` (`useVenuePulse`) и раз в 30 с (кальян наступает по времени, а не по записи); карточки стопкой в углу (место и вид — как подсказки станции `station-corner.tsx`, DS), не перекрывают окно отметки и ПИН; кнопка «Передал(а)» → `ackHallAlert(id,"hookah")`, карточка уходит сразу (оптимистично, при ошибке возвращается с текстом).
- [ ] **Step 7: Стенд:** резерв с кальяном на «через 10 мин» — плашка на станции, «Передал(а)» на одной вкладке станции убирает на другой. `pnpm exec tsc --noEmit && pnpm lint`. **Commit** `"Кальян к приходу: что приготовить и напоминание на станции (484)"`.

### Task 6: Открытые заказы Quick Resto (миграция 485)

**Files:**
- Create: `supabase/migrations/485_hall_open_orders.sql`, `supabase/tests/hall-open-orders.sql`
- Create: `src/lib/hall/open-orders.ts`, `src/lib/hall/open-orders.test.mts`, `src/lib/hall/open-orders-sync.ts`, `src/lib/sales/provider-pause.ts`
- Modify: `src/lib/sales/quickresto.ts` (`readOpenOrders`), `src/lib/guests/qr-stats.ts` (импорт `pauseProvider`), `src/app/api/cron/sales-shifts/route.ts`, `src/lib/hall/map.ts`, `src/lib/hall/card.ts` (+ test), `src/lib/hall/overview.ts` (+ test), `src/lib/hall/use-hall-day.ts`, `table-card.tsx`, `reservations-view.tsx`, `timeline-view.tsx`, `seat-popover.tsx`, `use-reservation-actions.ts`, `hall-header.tsx`

**Interfaces:**
- Produces (SQL):
  - `public.venue_table_orders(account_id, venue_id, table_id uuid, order_id bigint, opened_at timestamptz, total numeric(12,2), guests integer, waiter text, updated_at timestamptz)`, PK `(venue_id, order_id)`; FK `(account_id, venue_id)` → `venues`, `(account_id, table_id)` → `venue_tables` on delete cascade; индекс `(account_id, table_id)`; RLS select `has_venue_permission(venue_id,'crm.view_reservations')` с `(select …)`-обёрткой; пользователю только SELECT; в публикации `supabase_realtime` (с проверкой); триггеры пульса раздела `reservations` (как в 477; *финальная правка:* свой раздел `orders`, чтобы «Неделя / Месяц» не перечитывалась на заказы кассы).
  - `private.crm_open_orders_state(venue_id pk, account_id, ok_at timestamptz, down_since timestamptz)`.
  - `public.crm_open_orders_targets() returns jsonb` (service_role): `[{accountId, venues: [{venueId, tables: {"<qrTableId>": "<tableId>"}}]}]` — аккаунты с подключением Quick Resto, без активной паузы `provider_retry_at`, с живыми столами, у которых `quickresto_table_id`.
  - `public.crm_open_orders_save(p_account uuid, p_venues uuid[], p_rows jsonb, p_ok boolean) returns jsonb` (service_role): `p_ok` — заказы этих заведений заменяются набором `p_rows` (`[{venueId, tableId, orderId, openedAt, total, guests, waiter}]`; вставка/правка только изменившихся, удаление пропавших), `ok_at=now(), down_since=null`; `not p_ok` — строки не трогаются, `down_since=coalesce(down_since, now())`. Ответ `{changed}`.
  - `crm_hall_day` — тело из 481 + на сегодняшнем экране `openOrders: [{tableId, orderId, openedAt, total, guests, waiter}]` и `ordersDownSince`.
- Produces (TS):
  - `type OpenOrder = { orderId: number; qrTableId: number; openedAt: string; total: number; guests: number; waiter: string | null }`; `parseOpenOrders(raw: unknown): OpenOrder[] | null` (не массив — `null`; строки без стола, с `table.deleted`, без `id`/`openTime` — пропускаются); `trustOpenOrders(p: { elapsedMs: number; count: number }): boolean` с `OPEN_ORDERS_SLOW_MS = 10_000`, `OPEN_ORDERS_EMPTY_SLOW_MS = 3_000`; `cashierText(o: { total: number; guests: number; openedAt: string }, tz: string): string`; `ordersDownText(since: string | null, now: Date, tz: string): string | null` (`ORDERS_DOWN_QUIET_MS = 180_000`).
  - `readOpenOrders(connection: QuickRestoConnection, accountId: string): Promise<{ raw: unknown; elapsedMs: number }>` в `quickresto.ts` — `GET …/platform/online/api/list?moduleName=front.openorders`, Basic, через `salesRead`, `AbortSignal.timeout(12000)`, 429 → `SalesRateLimitError` (общий с `publicRead` помощник запроса — вынести, не копировать).
  - `pauseProvider(db: LooseDb, accountId: string, ms: number, tag: string): Promise<void>` — перенос из `qr-stats.ts` без изменения поведения.
  - `pollOpenOrders(): Promise<{ accounts: number; changed: number; distrusted: number; errors: number }>`; `runOpenOrdersTick(o: { deadline: number; secondAfterMs?: number }): Promise<{ polls: number; changed: number; errors: number }>` (второй опрос через `secondAfterMs = 30_000`, только если `Date.now() + 30_000 + 12_000 <= deadline`). *Финальная правка (ревью I-1):* заменено на `runFirstOpenOrdersTick` (в запросе тика) и `runSecondOpenOrdersTick` (через `after()`, ответ тика его не ждёт), см. `docs/sales-shifts.md`.
  - `HallDay.openOrders: HallOpenOrder[]`, `HallDay.ordersDownSince: string | null`; `CardKind` + `"cashier"` (по резервам свободен, на кассе открыт заказ); `TableCardModel.cashier: HallOpenOrder | null`.

- [ ] **Step 1: Тесты (падают).** `open-orders.test.mts`: `parseOpenOrders` на образце ответа `{id, openTime, tableOrderTotalMinusPayment: 3690, openGuestCount: 1, table:{id:12,title:"8",deleted:false}, currentWaiter:{id:1,title:"Лена"}}` → `[{orderId, qrTableId:12, total:3690, guests:1, waiter:"Лена", …}]`; без `table` / `deleted:true` — пропуск; `{}` → `null`. `trustOpenOrders({elapsedMs:15000,count:3})` → false; `{elapsedMs:4000,count:0}` → false; `{elapsedMs:1200,count:0}` → true; `{elapsedMs:4000,count:2}` → true. `cashierText({total:3690,guests:1,openedAt:"2026-12-01T14:42:00Z"},"Europe/Moscow")` → `"Занят по кассе · 3 690 ₽ · 1 гость · с 17:42"`. `ordersDownText` за 2 мин → `null`, за 5 мин → `"касса не отвечает с 17:40"`. `card.test.mts`: свободный стол с заказом → `kind:"cashier"`, свободный стол с резервом через час и заказом → `"cashier"`, сидящие + заказ → `"seated"` (заказ — только подпись). `overview.test.mts`: стол `cashier` не считается «свободно сейчас». SQL `hall-open-orders.sql`: `save(ok)` заменяет набор, повтор того же набора — `changed=0` (без записи и пульса); `save(not ok)` оставляет строки и ставит `down_since`; `targets` не отдаёт аккаунт на паузе и столы без `quickresto_table_id`/архивные; пользователь без `crm.view_reservations` не видит строк; `authenticated` не может вызвать `save`/`targets`; `crm_hall_day` отдаёт `openOrders` только на сегодня.
- [ ] **Step 2: Run** `node --test --experimental-strip-types src/lib/hall/open-orders.test.mts src/lib/hall/card.test.mts src/lib/hall/overview.test.mts` и SQL → FAIL.
- [ ] **Step 3: Миграция 485** (с проверками прав и публикации) и чистый модуль `open-orders.ts`, `card.ts`, `overview.ts`, `map.ts`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Опрос.** `open-orders-sync.ts`: на каждый аккаунт из `targets` — `getConnection` → `readOpenOrders`; `parseOpenOrders` = null, ошибка сети/таймаут или `!trustOpenOrders` → `save(p_ok=false)`; иначе строки по `tables` заведений → `save(p_ok=true)`; `SalesRateLimitError` → `pauseProvider(…, "[hall-open-orders]")` и `save(p_ok=false)`. В логи — только числа. `route.ts`: запуск `runOpenOrdersTick({ deadline: <начало тика> + 50_000 })` сразу после проверки секрета, параллельно остальной работе; `await` перед ответом в `try/catch`; поля ответа `openOrdersPolls`, `openOrdersChanged`, `openOrdersErrors`. Это шаг, не полоса: ротацию и check-ограничение `lane` не трогать.
- [ ] **Step 6: Экран.** `use-hall-day.ts`: вторая подписка `postgres_changes` на `venue_table_orders` (`venue_id=eq.<venue>`) → тот же `schedule`. Карточка: у `cashier` и у сидящих с заказом — строка подвала со значком чека и `cashierText` (одна высота карточек сохраняется: строка заменяет «свободен до …»); «Список» — у резерва, на столе которого заказ, подпись в колонке столов; «Таймлайн» — штриховая полоса «Занят по кассе» на строке стола от `openedAt` до «сейчас». Посадка («Разместить», «Пришли») на стол с заказом — `useConfirm` тон `warning`: «На столе 8 открыт заказ на кассе с 17:42. Всё равно посадить?», кнопка «Посадить». Резерв на другое время — без вопросов. `hall-header.tsx`: при `ordersDownText` — тихая подпись `text-muted-foreground`.
- [ ] **Step 7: Проверка.** Стенд: вставить строки в `venue_table_orders` admin-клиентом → карточка меняется < 2 с; ручной `curl -X POST -H "x-cron-secret: $CRON_SECRET" http://127.0.0.1:3000/api/cron/sales-shifts` — ответ ~через 30 с с `openOrdersPolls: 2` (на стенде без Quick Resto — `openOrdersErrors` или 0 аккаунтов, без 500). `pnpm exec tsc --noEmit && pnpm lint`.
- [ ] **Step 8: Commit** `"Открытые заказы Quick Resto: «Занят по кассе» на столах (485)"`.

### Task 7: Подсказка «это резерв?» (миграция 486)

**Files:**
- Create: `supabase/migrations/486_hall_order_match.sql`; extend `supabase/tests/station-hall-alerts.sql`
- Modify: `src/lib/hall/alerts.ts` (+ test), `src/components/shared/workstation/station-hall-alerts.tsx`, `src/app/(dashboard)/station/actions.ts`

**Interfaces:**
- Consumes: `crm_hall_alerts` (484), `venue_table_orders` (485), `crm_hall_alert_ack` с `kind='order_match'`.
- Produces (SQL): `crm_hall_alerts` (тело из 484) отдаёт `matches: [{reservationId, revision, orderId, guest, gender: 'male'|'female'|null, time: 'HH:MM', startsAt, tables: [code], tableCode}]` — резервы сегодняшнего дня `state='booked'`, не `voided`; заказ на любом из текущих столов резерва с `opened_at` в `[starts_at - 30 min, starts_at + duration)`; нет подтверждения `order_match` с этим `order_id`; один заказ — одному резерву (ближайшему по началу).
- Produces (TS): `orderMatchText(m: OrderMatchAlert): string`; `seatFromAlert(m: OrderMatchAlert, late?: boolean): Promise<ActionResult<{ revision: number; lateMin: number | null }>>` (server action: `crm_reservation_command('seat', …)` с ключом запроса `seat-alert:<reservationId>:<revision>`).

- [ ] **Step 1: Тесты (падают).** `alerts.test.mts`: `orderMatchText({guest:"Алексей Смирнов",gender:"male",time:"15:00",tableCode:"8"})` → `"Похоже, пришёл Алексей (резерв на 15:00, стол 8)?"`; `gender:"female"` → «пришла». SQL: заказ открыт за 20 мин до начала → совпадение; за 40 мин → нет; после конца резерва → нет; гость уже сел → нет; после ack `order_match` → нет, а «Занят по кассе» остаётся (строка заказа на месте); мероприятие, заказ на втором столе → совпадение.
- [ ] **Step 2: Run** → FAIL. **Step 3:** миграция 486, `alerts.ts`, `seatFromAlert` (`actionResult(…, "Не удалось посадить гостей")`). **Step 4: Run** → PASS.
- [ ] **Step 5: Плашка.** В `StationHallAlerts` — карточка с `orderMatchText` и кнопками «Да, посадить» (основная) / «Нет». «Да»: опоздание больше 15 мин (`lateNeedsChoice`) — сначала `LateArrivalDialog` (как `arrive` в `use-reservation-actions.ts`), потом `seatFromAlert`; успех — `toast.success("Алексей за столом 8")`. «Нет» → `ackHallAlert(id, "order_match", orderId)`. Сама подсказка никого не сажает.
- [ ] **Step 6: Стенд** (строка заказа вставлена вручную) + `pnpm exec tsc --noEmit && pnpm lint`. **Commit** `"Станция: «Похоже, пришёл …?» по заказу на столе резерва (486)"`.

### Task 8: День рождения сотрудника (миграция 487)

**Files:**
- Create: `supabase/migrations/487_staff_birthday_today.sql`, `supabase/tests/station-birthday.sql`
- Create: `src/lib/home/birthday-line.ts`, `src/lib/home/birthday-line.test.mts`
- Modify: `src/lib/workstation/session.ts`, `check-in-text.ts` (+ test), `check-in-sound.ts` (+ test), `home-shift.ts` (+ test), `src/components/shared/workstation/check-in-greeting.tsx`, `src/app/workstation/actions.ts`, `src/app/workstation/_components/entry-greeting.tsx`, `src/app/(dashboard)/station/_components/shift-block.tsx`, `src/lib/home/shift-now.ts`, `src/app/(dashboard)/dashboard/_components/shift-now-card.tsx`

**Interfaces:**
- Produces (SQL): `private.ws_birthday_on(p_born date, p_day date) returns boolean immutable` (месяц и день совпали; 29.02 в невисокосный год — 28.02); `workstation_check_in` (тело 474) и `workstation_check_in_self` (тело 469) отдают `birthday` по `profiles.birth_date` и рабочей дате заведения (`crm_hall_clock` + `crm_business_date`); `station_home_shift` (тело 471) — `birthday` у каждой строки; `public.home_shift_birthdays(p_venue uuid, p_day date, p_from timestamptz, p_to timestamptz) returns jsonb` — `has_venue_permission(p_venue,'schedule.view_all')`, иначе `[]`; `[{userId, firstName, gender}]` людей с опубликованной сменой в окне и днём рождения `p_day`; сами даты не отдаются.
- Produces (TS): `StationCheckIn.birthday`, `CheckInResult.birthday: boolean`; `CheckInTone` + `"birthday"` (`checkInTone` → `"birthday"` при `birthday && status==="marked"`), `CHECK_IN_TONES.birthday` — короткие фанфары; `checkInSelf(userId): Promise<{ birthday: boolean }>`; `StationShiftRaw.birthday`; `ShiftNow.birthdays: { userId: string; name: string; gender: "male" | "female" | null }[] | null`; `genitiveFirstName(name: string, gender: "male" | "female" | null): string | null`; `birthdayLine(people: { name: string; gender: … }[]): string | null`.

- [ ] **Step 1: Тесты (падают).** SQL: `ws_birthday_on('2000-02-29','2027-02-28')` true, `('2000-02-29','2028-02-28')` false, `('2000-02-29','2028-02-29')` true; `workstation_check_in` в день рождения → `birthday=true`, в ответе нет ключа с датой рождения; `home_shift_birthdays` без `schedule.view_all` → `[]`; `station_home_shift` → `birthday` у именинника. `birthday-line.test.mts`: `genitiveFirstName` — Никита→Никиты, Анна→Анны, Ольга→Ольги, Мария→Марии, Илья→Ильи, Иван→Ивана, Андрей→Андрея, Игорь→Игоря (male), Любовь→Любови (female), «Кейт» → `null`; `birthdayLine([{name:"Никита",gender:"male"}])` → `"Сегодня на смене день рождения у Никиты"`; два → «у Никиты и Анны»; если хоть одно имя не склоняется → `"Сегодня на смене день рождения: Кейт, Никита"`. `check-in-text.test.mts`: `checkInGreeting` для `birthday` → заголовок `"С днём рождения, Никита!"`. `check-in-sound.test.mts`: `checkInTone({status:"marked",shift:{},lateMinutes:10,birthday:true})` → `"birthday"`, `status:"already"` → `"quiet"`.
- [ ] **Step 2: Run** `node --test --experimental-strip-types src/lib/home/birthday-line.test.mts src/lib/workstation/check-in-text.test.mts src/lib/workstation/check-in-sound.test.mts src/lib/workstation/home-shift.test.mts` и SQL → FAIL.
- [ ] **Step 3: Миграция 487** (проверки владельца функций и прав — как в 474) и TS-модули. **Step 4: Run** → PASS.
- [ ] **Step 5: Праздник.** `check-in-greeting.tsx` и `entry-greeting.tsx` (вход своим ПИНом): при `birthday` — `celebrate()` (конфетти на весь экран; при `prefers-reduced-motion` — без конфетти), фанфары при включённом звуке станции, заголовок «С днём рождения, {имя}!». «Смена сейчас» станции и главной — значок `Cake` у именинника (подсказка «Сегодня день рождения»). Главная (`schedule.view_all`): `loadShiftNow` вызывает `home_shift_birthdays`, `ShiftNowCard` — строка `birthdayLine` над списком.
- [ ] **Step 6: Стенд** (именинник в seed через `profiles.birth_date`) + `pnpm exec tsc --noEmit && pnpm lint`. **Commit** `"День рождения сотрудника: приветствие на станции, торт в «Смене сейчас», строка на главной (487)"`.

### Task 9: Документация и порядок выкатки

**Files:**
- Modify: `docs/handbook/crm/hall.md` (мероприятия и «Условия», выбор столов по залам, «Неделя / Месяц», «Занят по кассе», «касса не отвечает», удаление резерва, ввод числа гостей, кальян «что приготовить»), `docs/handbook/org/workstations.md` (напоминание о кальяне, «Похоже, пришёл …?», день рождения), `docs/handbook/dashboard/*` (строка дня рождения в «Смене сейчас»), справка в приложении (`hall-help.tsx`, справка станции — если есть такой пункт), `docs/sales-shifts.md` (шаг открытых заказов: каждый тик, два опроса, недоверие к медленным/пустым ответам, пауза 429, поля ответа тика), `docs/quickresto-integration.md` (модуль `front.openorders`), `CLAUDE.md` (абзац «Резервы»: мероприятие = 2+ стола, `event_terms`, `venue_table_orders`; список шагов тика), сам план — раздел «Порядок выкатки» ниже.

- [ ] **Step 1:** обновить документы (пользовательским языком в handbook, без RPC и колонок).
- [ ] **Step 2:** финальная проверка: `pnpm exec tsc --noEmit && pnpm lint && node --test --experimental-strip-types "src/lib/hall/*.test.mts" "src/lib/audit/*.test.mts" "src/lib/workstation/*.test.mts" "src/lib/home/*.test.mts"`, все новые SQL-тесты и `hall-reservations.sql`, `hall-autoclose.sql`, `station-checkin.sql`, `station-check-in-greeting.sql` — PASS; номера миграций сверены с `origin/main`.
- [ ] **Step 3: Commit** `"Документация: мероприятия, неделя/месяц, открытые заказы, день рождения"`.

#### Порядок выкатки

Сначала база, потом код: новый экран и станция зовут функции 481–487 (`crm_hall_range`, `crm_reservation_delete`, `crm_hall_alerts`, `crm_hall_alert_ack`, `crm_open_orders_*`), без миграций они упадут. Старая сборка на новой базе работает: новые поля ответов она игнорирует, `party_size` и число столов только расширены.

1. **Перед накатом.** `git fetch origin main` и сверить номера: файлы 481–487 не должны совпасть с чужими (параллельные PR занимают номера). На 01.12.2026 номер 481 занят и открытым PR «Гости: статусы по личному ритму» (`481_crm_guest_statuses.sql`, функции не пересекаются): кто мержится вторым — перенумеровывает свои миграции на следующие свободные. Проверить, что на проде есть всё до 480 включительно (реестр `supabase_migrations`), иначе 481 возьмёт тела `crm_reservation_command`/`crm_hall_day` из несуществующих версий. Сохранённые логины Quick Resto должны проходить новую проверку логина (перед каждым запросом к Quick Resto; иначе все чтения полос продаж и гостей аккаунта откажут): `select account_id, login ~* '^[a-z0-9][-a-z0-9]{0,62}$' as ok from integration_connections where provider = 'quickresto';` — у всех `ok = true` (на проде 01.12 — проходит).
2. **Накат по очереди 481 → 482 → 483 → 484 → 485 → 486 → 487**, каждая под `supabase_admin` (функции «Резервов» и станции принадлежат ему; на локальном стенде — тоже под ним): `ssh woord-vps`, затем `docker exec -i <контейнер БД> psql -U supabase_admin -1 -v ON_ERROR_STOP=1 < supabase/migrations/NNN_*.sql` (heredoc/stdin обязательно с `-i`, иначе ничего не выполнится). Своих `begin/commit` в 481–487 нет, поэтому `-1` годится. Перед накатом — пробный прогон с откатом (в конце каждой есть проверки прав, владельца и `search_path`: они сами падают, если права не выставились). Файл для него сначала скопировать в контейнер, прогон — **без** `-1`, иначе `rollback` не сработает: `docker cp supabase/migrations/NNN_*.sql <контейнер БД>:/tmp/NNN.sql`, затем `docker exec -i <контейнер БД> psql -U supabase_admin -v ON_ERROR_STOP=1 -c 'begin' -f /tmp/NNN.sql -c 'rollback'` (одна сессия; в выводе последней строкой — `ROLLBACK`). Пробный прогон 482+ без настоящего наката предыдущих упадёт на зависимостях — их проверять по очереди после наката предыдущей. После каждой — строка в реестр применённых миграций (`insert into supabase_migrations.schema_migrations`, как у предыдущих).
3. **486 правилась после создания** (ревью Task 7: `crm_hall_alerts` отдаёт ещё `now` — время базы для вопроса об опоздании). Катить файл из ветки в его **итоговом** виде; если 486 уже накатывали из коммита `38509a6e`, повторить `create or replace` итоговой версии — она идемпотентна.
4. **Что меняет данные.** 481: у открытых резервов на 2+ стола с VIP-депозитом сумма переносится в «Условия» (на 01.12 на проде такой один) — до наката сохранить `select id, deposit from reservations …` для сверки; ограничение `party_size` расширяется до 500 (откат — только вручную). 483 добавляет право `crm.delete_reservations` только роли владельца; само удаление резервов необратимо — предупредить владельца. 484, 485, 487 создают новые таблицы (подтверждения станции, `venue_table_orders`, отметки поздравлений) и не трогают существующие данные; 485 добавляет `venue_table_orders` в публикацию `supabase_realtime` (проверяется в самой миграции). Тексты `raise exception` — по-русски.
5. **Redeploy в Coolify вручную** (мерж в `main` прод не выкатывает). Если сборка в Coolify падает на шаге `apt` (01.12.2026 зеркала Ubuntu были недоступны с сервера) — повторить позже; до выкатки кода на проде работает только база: старый экран не шлёт `terms`, опрос заказов не идёт (`venue_table_orders` пуста, «Занят по кассе» не появляется), поздравлений и напоминаний станции нет. Выкатка безопасна для открытых форм (`deploySafe`, черновики): «Условия» (`terms`) идемпотентны по ключу запроса; у удаления ключа нет — повтор после потерянного ответа отвечает «Резерв недоступен. Обновите зал» (резерв уже удалён), окно показывает ошибку, зал перечитывается.
6. **После выкатки.** Ответ тика `/api/cron/sales-shifts` содержит `openOrdersPolls: 1` (первый опрос — в запросе тика; второй, через 30 с от начала, идёт после ответа и в ответ не попадает: `ok_at` в `private.crm_open_orders_state` обновляется дважды в минуту, ~:00 и ~:30 от начала тика). Лог хоста `/var/log/crm-module-workers.log` за 10 минут после выкатки: тик sales-shifts отвечает за секунды (как до ветки, не 30–53 с), минут без запуска нет (`flock` не пропускает), обрывов на 55-й секунде нет, `/api/cron/payroll` идёт каждую минуту; в `venue_table_orders` появляются строки при открытом заказе; `pg_stat_statements` по `crm_open_orders_save` и `crm_hall_alerts` — без всплеска (станция зовёт `crm_hall_alerts` по пульсу); у заведения заполнены связанные столы (`quickresto_table_id`), иначе заказы не видны; владельцу выдано право «Удалять резервы» (по умолчанию оно только у системной роли владельца); дату рождения сотрудников в ответах станции не видно (только признак `birthday`).
