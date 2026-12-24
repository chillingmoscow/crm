# Приходные накладные: оплата — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Проведённую накладную отмечают оплаченной (счёт и дата) и снимают отметку в Sheerly; отметка встаёт в Quick Resto.

**Architecture:** Команда работает с номером документа Quick Resto: перечитать → записать намерение у себя → `update` → перечитать → записать подтверждённое. Намерение (`pending`) переживает сбой: пока исход неизвестен, накладная «Проверяется», и его доводит открытие карточки или общий тик. Подтверждённая отметка лежит в `private.supply_payment_marks` и сразу переносится в зеркало, если накладная там есть.

**Tech Stack:** Next.js 15, React 19, TypeScript strict, Supabase, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-23-supplies-create-design.md`, раздел «Оплата»; контракт — `docs/quickresto-integration.md`, «Операции над приходной накладной». Делаем в этой же сессии («Да, начинай»).

## Global Constraints

- Миграция `541` (перепроверить перед PR), тела `supply_rows`, `supply_list`, `supply_detail`, `stock_supply_assert_unpaid` — из `539`. Без своих `begin/commit`. База PR — `main`.
- Право — `stock.post_supplies`; на станции не действует. Проверяет база, а не только экран.
- Оплата — на всю сумму. Отмечаем только проведённую. Дата — не в будущем (по дню заведения) и не старше года.
- Своя копия меняется только после повторного чтения. Вместе с ней сбрасывается `supply_sources.source_hash`, а идущее чтение накладных начинается заново.
- Дата оплаты старше 6 дней — «Расход в Adesk сам не появится»; снятие — «Расход в Adesk не удалится»; повторная отметка — «Оплату уже отмечали …».
- Итоги месяца считаются по связям с расходами, как прежде.
- Журнал: `stock.supplies.paid`, `stock.supplies.unpaid`; суммы видны только с `stock.post_supplies` или `finance.view_transactions`.
- На проде ничего не пишем: проба оплаты проведённой накладной — после PR, с отдельным «да» владельца.

## Review Focus

1. Quick Resto записал отметку, но не ответил — вторую не ставим, «Проверяем» само превращается в «Отмечена» (Task 2).
2. Источник накладных не подключён (так сейчас на проде) — отметка всё равно видна в списке и не даёт отменить проведение (Task 1).
3. Накладную уже отметили прямо в Quick Resto другим счётом — чужую отметку не перезаписываем, показываем её (Task 2).
4. Отметили в 9 утра сегодняшним днём — время оплаты не уходит в будущее; ночью день берётся по поясу заведения (Task 2).
5. Чтение накладных началось до отметки, а закончилось после — старое состояние её не затирает (Task 1).

---

### Task 1: Миграция 541

**Files:** Create `supabase/migrations/541_supply_payment_marks.sql`, `supabase/tests/supply_payment_marks.sql`; Modify `src/types/database.ts`.

**Produces:**
- `public.stock_payment_accounts(account_id, external_id bigint, title, deleted, synced_at)`; чтение — `stock.post_supplies`.
- `private.supply_payment_marks(account_id, venue_id, qr_id, paid, paid_at, paid_date, payment_account_id, payment_account_title, last_paid_date, pending jsonb, …)`, `unique (venue_id, qr_id)`.
- `stock_supply_payment_target(p_venue, p_row) → {qrId, actId, number, supplier, amountCents, processed, paid, paidDate, accountTitle, lastPaidDate, defaultAccountId, pending}` — `authenticated`.
- `stock_supply_payment_begin(p_venue, p_row, p_paid, p_paid_at, p_account)` — `authenticated`; пишет `pending`, отказывает при живом чужом.
- `stock_supply_payment_finish(p_venue, p_qr, p_state {paid, paidAt, accountId, accountTitle, version}, p_own, p_user) → boolean` — `service_role`.
- `stock_supply_payment_pending(p_limit)` — `service_role`, намерения старше 2 минут.
- `supply_list`: `payment.state` получает `marked`, `payment.checking`; фильтр `p_paid = 'marked'`; `unpaid` — без отмеченных.

- [ ] SQL-тест: права, отказ черновику, будущей дате, чужому счёту; отметка без зеркала; с зеркалом (история, хэш, перезапуск чтения); снятие и `lastPaidDate`; `unpost_check` отказывает отмеченной и проверяемой; журнал закрыт без права на цены. Запустить — падает.
- [ ] Миграция. Тест и `stock_supplies.sql` проходят. Commit.

### Task 2: Отметка в Quick Resto

**Files:** Create `src/lib/stock/acts/supply-payment.ts`, `supply-payment.test.mts`; Modify `client.ts` (`updateIncomingPaymentBackOffice`, `listPaymentAccounts`), `ports.ts`/`runtime.ts`/`fakes.mts` (`QrPort.setPayment`), `supply-sync.ts` (`parsePaymentAccounts`, `syncPaymentAccounts`), `quickresto-sync.ts`.

**Produces:**
- `paymentOf(doc): SupplyPaid`, `samePayment(a, b)`, `paidAtFor(date, timezone, now): number | null`, `paymentDateIssue(date, today)`.
- `markSupplyPayment(deps, target, wanted): Promise<{ state: 'done' | 'checking' }>`; `settleSupplyPayment(deps, target): Promise<{ state: 'done' | 'checking'; paid: SupplyPaid }>`.

- [ ] Тесты по Review Focus 1, 3, 4 и: отказ Quick Resto снимает намерение; повтор той же отметки второй записи не делает; удалённая и непроведённая — отказ. Падают.
- [ ] Реализация, тик (`runSupplyPaymentChecks` в шаге актов). Тесты проходят. Commit.

### Task 3: Экран

**Files:** Create `documents/supplies/_components/paid-mark.tsx`, `payment-actions.ts`; Modify `supply-panel.tsx`, `payment-panel.tsx`, `payment-badge.tsx`, `supplies-client.tsx`, `src/lib/supplies/types.ts`, `src/lib/audit/*`.

- [ ] Действия `loadSupplyPayment`, `markSupplyPaid`, `unmarkSupplyPaid` через `actionResult`; клиент — `deploySafe`.
- [ ] Карточка: «Отметка об оплате» (тем, кто проводит, и финансам) и «Расход в финансах» — отдельно; окна отметки и снятия.
- [ ] Список: «Отмечена», «Проверяем», фильтр. Фразы журнала и их тест. Commit.

### Task 4: Справка и проверка

- [ ] `docs/quickresto-integration.md` (итоги пробы 24.12.2026), `supplies.md`, `roles.md`, `audit.md`, `supplies-help.tsx`, `CLAUDE.md`.
- [ ] CI-набор, `next build`, стенд: компьютер и 375 px, с финансовым правом и без него.
- [ ] Независимое ревью, исправить всё, PR.
