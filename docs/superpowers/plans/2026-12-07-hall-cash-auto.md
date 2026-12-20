# «Резервы»: полная синхронизация с кассой — план

**Goal:** открыли, пересадили, рассчитали на кассе — в «Резервах» то же самое само.

**Architecture:** всё решает база в конце каждого опроса кассы (`private.crm_hall_cash_sync` из
`crm_open_orders_save` и `crm_open_orders_history`): закрытие, затем привязка, приход, новая посадка.
Экран только показывает и даёт откатить.

**Spec:** `docs/superpowers/specs/2026-12-07-hall-cash-auto-design.md`

## Global Constraints

- «Резерв», не «бронь»; без « · » и без обрезки «…»; карточки столов одной высоты.
- Миграция 512: `set search_path`, права проверяются в самой миграции, `crm_hall_day`,
  `crm_hall_alerts`, `crm_open_orders_save/_history` берут тела из 511, `crm_hall_cash_seat` — из 505.
- Сначала миграция, потом приложение. Общую локальную базу не сбрасывать, тесты в `begin … rollback`.

## Review Focus

- Гости рассчитались, новые открыли заказ раньше, чем стол закрылся: новые не наследуют старых.
- Переезд: новый номер ещё не прочитан — ни новой посадки, ни закрытия старой.
- Касса не отвечает или вернула сбой: ничего не закрывается и не создаётся.
- Удалили или отменили руками при открытом чеке: касса не создаёт заново и не отмечает снова.
- Первый опрос после выкатки: уже открытые и уже записанные заказы не задваиваются.

## Tasks

1. **База** — `supabase/migrations/512_hall_cash_auto.sql`, тест `supabase/tests/hall-cash-auto.sql`.
   - `crm_reservation_orders.missed, gone_at`; `private.crm_cash_records(reservation_id, account_id,
     venue_id, kind 'walk_in'|'arrival', revision, moved, guests_unknown)`;
     `private.crm_ignored_orders(venue_id, table_id, opened_at)` — заполняет триггер удаления резерва,
     переезжает с чеком; триггер «вернули в Ждём из сидят/завершён» пишет «Нет» по открытым чекам.
   - `private.crm_hall_cash_sync(account, venues)`; `crm_orders_autolink` и `crm_hall_paid` удаляются.
   - `crm_hall_day`: у резерва `cash: {kind, untouched, guestsUnknown}|null`, `paid` — false;
     `crm_hall_alerts`: `matches` и `paid` пустые.
   - RPC `crm_hall_cash_split(venue, id, revision)`, `crm_hall_cash_merge(venue, keep, cash)`;
     `crm_hall_cash_seat` отделяет чеки у сидящих, оставляя им хотя бы один.
   - Старые тесты кассы (`hall-cash-*.sql`, `hall-paid-table.sql`, `hall-open-orders.sql`) —
     переписать под новое поведение или удалить отменённые случаи.
2. **Экран без лишних действий** — убрать строки `cash:` и их панель как вид посадки, «Это он?»,
   «Стол рассчитан», напоминания станции о них (кальян остаётся).
3. **Откаты** — «Это другие гости» (split у отмеченного кассой резерва; отделение чеков у сидящих),
   вопрос «Это они же?» перед «Пришли», пересадкой и посадкой без резерва, затем merge.
4. **Число чеков** — «2 чека, 21 962 ₽» вместо «Касса: …» (`cash-seating.ts`, тест).
5. **Тексты** — журнал (`crm-hall-text.ts`), `docs/handbook/crm/hall.md`, `hall-help.tsx`,
   `docs/handbook/org/workstations.md`, `docs/sales-shifts.md`, «Что нового» станции.
