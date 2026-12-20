# «Резервы»: касса как источник посадок — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** касса Quick Resto разбирает забытые резервы, занятый по кассе стол работает как посадка, сотрудник видит гостя и может удалить ошибочный резерв.

**Architecture:** семь задач, каждая — отдельный PR от `main`, по порядку. Правила живут в базе (RPC) и в чистых модулях `src/lib/hall/`; компоненты только показывают. Несохранённая посадка по кассе не пишется в базу, а выводится из `venue_table_orders`.

**Tech Stack:** Next.js 15, React 19, TypeScript, Supabase Postgres (plpgsql), `node:test`, SQL-тесты `supabase/tests/`.

**Spec:** `docs/superpowers/specs/2026-12-03-hall-cashier-seating-design.md`

## Global Constraints

- Репозиторий публичный: имён, телефонов и данных гостей в коде, тестах и документах нет.
- Тексты по-русски, слово «резерв» (не «бронь»); без « · » в новых подписях, счётчик в скобках; имена не обрезаются многоточием; карточки столов одной высоты.
- Подтверждения — только `ConfirmDialog` / `useConfirm()`; перед UI читать `docs/design-system.md` и `docs/mobile-web.md`.
- Номера миграций ниже (497–502) перепроверить по `origin/main` и открытым PR перед созданием. `create or replace` берёт тело из последней версии функции; в теле — `set search_path`; после GRANT/REVOKE — проверка прав в самой миграции; накат на прод под `supabase_admin`, порядок и строка в реестре миграций — в шапке файла.
- Прежняя сборка работает со старой и новой базой во время выкатки; новые пишущие формы — по правилам `deploySafe` и черновиков (CLAUDE.md «Выкатка не должна терять и задваивать записи»).
- Новый код журнала — с фразой в `src/lib/audit/`.
- Каждый PR обновляет `docs/handbook/crm/hall.md` и `hall-help.tsx`; станция — ещё `docs/handbook/org/workstations.md`.
- Проверка PR: `pnpm exec tsc --noEmit`, `pnpm lint`, `node --test --experimental-strip-types "src/**/*.test.mts"`, `node scripts/test-guests.mjs`, затронутые `supabase/tests/*.sql` на локальной базе (после проверки, что она не занята чужой сессией); экран — в браузере на локальном стенде, сервер через Bash.
- PR открывать и ждать зелёный CI; мержить только по команде Павла.

## Review Focus

- Касса отвечает пусто, медленно или с ошибкой: никто не переезжает, не закрывается и не пропадает (тест в задаче 7).
- За забытый день нет удачной загрузки продаж: резерв остаётся «Ждём», а не «Не пришли» (задача 5).
- Два устройства одновременно сохраняют одну посадку по кассе: получается одна (задача 6).
- Раздельный счёт (два чека с одним временем открытия) переносят частично: никого не двигаем (задача 7).
- Вкладка прошлой сборки удаляет резерв без причины: понятный отказ, а не техническая ошибка (задача 1).

---

### Task 1: Удаление резерва сотрудниками с причиной

**Files:**
- Create: `supabase/migrations/497_reservation_delete_reason.sql`
- Modify: `src/app/(dashboard)/crm/hall/actions.ts` (`deleteReservation`), `_components/delete-reservation-dialog.tsx`, `_components/hall-client.tsx` (`removeReservation`), `src/lib/audit/` (фраза `crm.reservation.deleted`)
- Test: `supabase/tests/hall-reservation-delete.sql`, `supabase/tests/workstation-permissions.sql`, `supabase/tests/workstation-home.sql`

**Interfaces:**
- Produces: `public.crm_reservation_delete(p_venue uuid,p_id uuid,p_revision integer,p_with_guest boolean,p_reason text) returns jsonb`; `deleteReservation(id: string, revision: number, withGuest: boolean, reason: string)`.

- [ ] **Step 1: Тесты.** В SQL: должность с `crm.cancel_reservation` после миграции имеет `crm.delete_reservations`; удаляет в обычной сессии и в сессии станции; пустая причина и причина из пробелов → `Укажите причину удаления`; 501 знак → `Причина слишком длинная`; в `audit_logs.details->>'reason'` — переданный текст; старая четырёхаргументная → `Укажите причину удаления — обновите страницу`. Списки набора станции в двух тестах — 12 кодов.
- [ ] **Step 2:** прогнать три файла через `psql -v ON_ERROR_STOP=1`; ожидается падение.
- [ ] **Step 3: Миграция.** `station_only=true`; `role_permissions` — выдать всем ролям, где `crm.cancel_reservation` выдано; новая пятиаргументная функция (тело 484 + причина в `details`); старая заменяется на `raise exception`; обновить проверку 484 «не входит в набор станции» не нужно — 484 не редактируется.
- [ ] **Step 4:** тесты зелёные.
- [ ] **Step 5:** в окне удаления — обязательное поле «Причина», кнопка выключена, пока пусто; причина показывается в фразе журнала.
- [ ] **Step 6:** проверки PR, справка, commit `feat(hall): удаление резерва сотрудниками с причиной`.

### Task 2: «Завершены и отмены (N)» справа от вкладок

**Files:**
- Modify: `src/lib/hall/reservations.ts`, `_components/reservations-view.tsx` (убрать `TableControlPin`; пустое состояние «Показать завершённые и отменённые (N)»), `_components/hall-header.tsx`, `_components/hall-context.tsx`, `hall-client.tsx`
- Test: `src/lib/hall/reservations.test.mts`

**Interfaces:**
- Produces: `doneCount(rs: Pick<HallReservation,"state">[]): number`; `doneToggleLabel(n: number): string`.

- [ ] **Step 1:** тесты `doneCount` (finished, cancelled, no_show считаются; booked, seated нет) и `doneToggleLabel(3) === "Завершены и отмены (3)"`; запустить, упадут.
- [ ] **Step 2:** реализовать; переключатель (`aria-pressed`) стоит в строке вкладок перед «Обзор», только на «Списке», считает и день, и период; при N=0 и выключенном — не показывается.
- [ ] **Step 3:** тесты зелёные; в браузере: широкий экран и телефон (перенос на строку без горизонтальной прокрутки).
- [ ] **Step 4:** commit `feat(hall): завершённые и отмены — переключатель у вкладок`.

### Task 3: Гость в новом резерве и один расчёт любимых столов

**Files:**
- Create: `supabase/migrations/498_guest_fav_tables_one_rule.sql`, `_components/guest-facts.tsx`
- Modify: `_components/reservation-view.tsx` (вынести `WhatToKnow`, `HistoryStrip`), `booking-step-guest.tsx`, `booking-step-tables.tsx`, `reservation-edit.tsx`, `src/lib/hall/booking.ts`, `actions.ts` (`searchGuests`: те же поля, что в дне)
- Test: `src/lib/hall/booking.test.mts`, `supabase/tests/guest-portrait.sql`, `supabase/tests/hall-reservations.sql`

**Interfaces:**
- Produces: `private.crm_guest_fav_tables(uuid,uuid,uuid[])` — сигнатура прежняя; `FitRow.favouriteRank: number | null` (вместо `favourite`), `UnfitRow.favouriteRank: number | null`; `<GuestFacts guest={HallGuest} />`.

- [ ] **Step 1:** тесты. SQL: стол из двух дней только по чекам — любимый; один визит — нет; окно 6 месяцев, если в нём ≥3 дней визитов, иначе 12; не больше трёх; порядок по визитам. TS: любимый на 2 места при 4 гостях → `favouriteRank === null`; занятый подходящий по размеру → ранг сохраняется в `unfit`; ранги 1, 2, 3 и сортировка.
- [ ] **Step 2:** запустить, упадут.
- [ ] **Step 3:** миграция — правило окна и источников взять из `private.crm_guest_portrait` (493); `crm_guest_portrait_brief` берёт стол из того же расчёта. Из `favText` убрать развилку с `brief.table`.
- [ ] **Step 4:** UI: после выбора гостя — `GuestFacts` (права как в панели резерва: без `crm.view_guest_details` подробностей нет); метки «любимый №N».
- [ ] **Step 5:** тесты, браузер, справка, commit `feat(hall): гость в новом резерве и любимые столы одним правилом`.

### Task 4: Несколько компаний за столом

**Files:**
- Create: `supabase/migrations/499_hall_shared_tables.sql`
- Modify: `src/lib/hall/status.ts`, `card.ts`, `drag.ts`, `timeline.ts`, `_components/table-card.tsx`, `tables-view.tsx`, `timeline-view.tsx`, `seat-popover.tsx`, `use-reservation-actions.ts`, `use-table-drag.ts`
- Test: `src/lib/hall/{status,card,drag,timeline}.test.mts`, `supabase/tests/hall-reservations.sql`, `hall-events.sql`

**Interfaces:**
- Produces: `reservation_tables.holds boolean not null default true` (ведёт триггер на `reservations.state`: `true` только у `booked`); ограничение `reservation_tables_no_overlap … where(active and holds)`. `tableState(...)` дополнительно возвращает `seated: HallReservation[]` (по приходу); `TableCardModel.others: R[]`; `sharedSeatQuestion(tables: { code: string; seated: string[]; heldAt: string | null }[], verb?: string): string | null`.

- [ ] **Step 1:** тесты. SQL: два «ждём» на пересекающееся время — отказ, как сейчас; `walk_in`, `seat`, `move` сидящих на занятый стол — успех; новый резерв поверх сидящих — отказ, как сейчас; «Отменить» посадку, возвращающую «ждём» на занятое резервом время, — отказ. TS: две сидящие компании — обе в модели; тексты вопроса «Стол 2: уже сидят <имя>. Всё равно посадить?» и «Стол 2 держит резерв на 18:00. Всё равно посадить?».
- [ ] **Step 2:** запустить, упадут.
- [ ] **Step 3:** миграция: колонка, триггер, пересоздать ограничение; в `crm_reservation_command` (тело 482) для `n.state='seated'` убрать отказы `crm_hall_occupied` и пересечения, advisory-lock по столам оставить и взять его же для `create`/`update`.
- [ ] **Step 4:** клиент: вопрос вместо запрета (в том числе «до следующего резерва меньше 30 минут»); карточка той же высоты — две строки, при трёх и больше первая и «ещё 2 компании»; в «Таймлайне» пересекающиеся полосы делят высоту строки; действия — у каждой компании.
- [ ] **Step 5:** тесты, браузер (две и три компании, телефон), справка, commit `feat(hall): несколько компаний за одним столом`.

### Task 5: Забытые «Ждём» разбираются по кассе

**Files:**
- Create: `supabase/migrations/500_hall_forgotten_by_cash.sql`, `supabase/tests/hall-forgotten.sql`
- Modify: `src/app/api/cron/sales-shifts/route.ts` (шаг после `crm_hall_autoclose`), `actions.ts`, `_components/reservation-view.tsx`, `src/lib/hall/reservations.ts` (подпись «Не пришли (автоматически)»), `src/lib/hall/map.ts`, `src/lib/audit/`, `docs/sales-shifts.md`

**Interfaces:**
- Consumes: задача 4 (посадки пересекаются).
- Produces: `reservations.cash_resolved boolean not null default false`; `public.crm_hall_resolve_forgotten() returns jsonb` (`{came,absent,waiting}`, только `service_role`); `public.crm_reservation_correct(p_venue uuid,p_id uuid,p_revision integer,p_came boolean,p_input jsonb) returns jsonb` (`p_input` при `p_came`: `{tableIds,arrivedAt,finishedAt}`); поле дня `cashResolved: boolean`.

- [ ] **Step 1: SQL-тесты**, по правилам спеки §1: дубль (у гостя есть другая посадка того дня) → `no_show` + `cash_resolved`; чек по карте на другом столе → `finished`, стол и время из чека, `late_min` null; чек без карты на столе резерва в окне; раздельный счёт — одна компания; две непересекающиеся компании → `no_show` авто; чек, уже отнесённый к другому резерву или с ответом «Нет» (`crm_hall_alert_acks`), не берётся; нет удачной `sales_sync_jobs` дня, завершённой после закрытия, или чек без прочитанного времени → остаётся `booked`; стол без связи с Quick Resto → `booked`; старше 7 рабочих дней не трогается; повторный запуск ничего не меняет. Авто-неявка не входит в `noshow` сводки и списка гостей; «Гости не приходили» — входит; исправление без `crm.manage_reservations` и старше 7 дней — отказ.
- [ ] **Step 2:** запустить, упадут.
- [ ] **Step 3:** миграция: колонка (с `grant select`), две функции; `crm_guest_stats_many` (489) и счётчики `noshow` в последних версиях функций из 475/481 — `and not cash_resolved`; `crm_guest_check_times_next` (480) берёт и дни, где есть только `booked`; `crm_hall_day` (486) отдаёт `cashResolved`. Чек, пустой после всех повторов, не ждём. Журнал: `crm.reservation.cash_came`, `.cash_absent`, `.corrected`, `user_id null` у разбора.
- [ ] **Step 4:** шаг cron: сбой пишется в лог и счётчик ответа, тик не ломает.
- [ ] **Step 5:** карточка: пометка «Заполнено по кассе», действия «Гости не приходили» / «Гости приходили» (стол, приход, уход).
- [ ] **Step 6:** тесты, справка, commit `feat(hall): забытые резервы закрываются по чекам кассы`. Перед накатом на прод — прогнать функцию в транзакции с `rollback` и показать Павлу числа.

### Task 6: Посадка по кассе и подсказка «Это он?»

**Files:**
- Create: `supabase/migrations/501_hall_cash_seating.sql`, `src/lib/hall/cash-seating.ts` + `.test.mts`, `_components/cash-seating-panel.tsx`, `supabase/tests/hall-cash-seating.sql`
- Modify: `map.ts`, `card.ts`, `overview.ts`, `actions.ts`, `hall-actions.ts`, `table-card.tsx`, `reservations-view.tsx`, `timeline-view.tsx`, `use-reservation-actions.ts`, `src/lib/audit/`

**Interfaces:**
- Consumes: задача 4.
- Produces:
  - `private.crm_reservation_orders(account_id, venue_id, reservation_id fk on delete cascade, table_id, opened_at)`, первичный ключ `(venue_id, opened_at, table_id)`;
  - `public.crm_hall_cash_seat(p_venue uuid,p_request uuid,p_input jsonb) returns jsonb`, `p_input = {tableId, openedAt: string[], partySize, durationMin, guest?}` → `{id, revision}`;
  - поля дня: `openOrders[].reservationId: string | null`, `reservations[].fromCash: boolean`;
  - `cashSeatings(orders: HallOpenOrder[], rs: HallReservation[], matches: OrderMatchAlert[], isToday: boolean): CashSeating[]`, `CashSeating = { tableId; openedAt: string[]; openedMin; total; guests; waiter }`;
  - `cashDurationMin(openedMin: number, nextStartMin: number | null): number`.

- [ ] **Step 1: TS-тесты.** Заказ без связи на свободном столе → посадка; два заказа → одна, сумма, раннее время; заказ прошлого рабочего дня, чужой день, связанный заказ, стол с сидящими, стол с ожидающей подсказкой → посадки нет; `cashDurationMin(1000, null) === 180`, `(1000, 1060) === 60`, `(1000, 1010) === 30`.
- [ ] **Step 2: SQL-тесты.** Сохранение создаёт `seated`, `walk_in`, `arrived_at` = раннее открытие; повтор того же `p_request` — прежний ответ; другой запрос на тот же заказ → `Этот чек уже записан — обновите зал`; заказа нет → `Чек на кассе уже закрыт. Обновите зал`; ждущий резерв на столе не мешает; без `crm.manage_reservations` — отказ; удаление резерва снимает связь.
- [ ] **Step 3:** запустить, упадут; реализовать модуль, миграцию и действие.
- [ ] **Step 4:** экран: статус «Сидят», «Гость не указан», гости с кассы («гостей не указано» при нуле), «с 19:44», строка «Касса: 21 962 ₽»; группа «Сейчас в зале», «Откуда» — «Касса», без многоточия; панель (гость, число гостей, «до скольки», «Пересадить», «Закрыть стол») — первое сохранение, включая пересадку и закрытие, сначала `crm_hall_cash_seat`; «Это другие гости» на подписи кассы у посадки и выбор чеков в несохранённой.
- [ ] **Step 5:** подсказка: `loadHallDay` берёт совпадения из `crm_hall_alerts` (сегодня); на карточке и в строке «Ожидаем» — «На кассе открыт заказ в 18:03. Это он?», «Да, пришёл» (обычная `seat`), «Нет» (`crm_hall_alert_ack`, вид `order_match`). Сбой чтения совпадений день не ломает.
- [ ] **Step 6:** тесты, браузер (в том числе сессия станции), справка, commit `feat(hall): стол по кассе — посадка; «Это он?» на экране`.

### Task 7: Гости переезжают за кассой

**Files:**
- Create: `supabase/migrations/502_hall_follow_cash_move.sql`, `supabase/tests/hall-follow-cash.sql`
- Modify: `src/lib/audit/`, `table-card.tsx`, `docs/sales-shifts.md`

**Interfaces:**
- Consumes: `private.crm_reservation_orders` (задача 6).
- Produces: `public.crm_open_orders_save` (тело 486) при `p_ok` связывает и пересаживает; ответ `{changed, moved}`.

- [ ] **Step 1: Проверка в Quick Resto (стоп-точка).** Павел открывает пробный заказ и переносит его на другой стол; до и после читаем `venue_table_orders` на проде только на чтение. Время открытия сохраняется — продолжаем; нет — останавливаемся и пересматриваем раздел спеки.
- [ ] **Step 2: SQL-тесты.** Заказ без связи на столе с ровно одним сидящим резервом связывается; перенос целиком → резерв на новом столе, прежний стол в истории, журнал `crm.reservation.moved` с «пересажены по кассе»; занятый стол и стол с резервом — переезжает; у двух чеков с одним временем переехал один → никто; чек исчез без появления → никто; `p_ok=false` → никто; закрытый резерв не двигается.
- [ ] **Step 3:** запустить, упадут; реализовать (строки `reservation_tables` — как у действия `move`).
- [ ] **Step 4:** карточка нового стола при резерве впереди показывает «На столе резерв на 19:00» предупреждением.
- [ ] **Step 5:** тесты, справка, commit `feat(hall): гости переезжают за чеком кассы`.
