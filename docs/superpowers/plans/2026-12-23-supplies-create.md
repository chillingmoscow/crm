# Приходные накладные: внести и провести — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Накладную вносят в Sheerly, она уходит черновиком в Quick Resto, проводится, отменяется и видна в одном списке с накладными Quick Resto.

**Architecture:** Накладная — четвёртый вид акта (`stock_acts.kind = 'supply'`) в механизме `src/lib/stock/acts`: отправка, повтор, метка, проведение и сверка общие, деньги и поставщик — в отдельных модулях `supply-*.ts` и отдельной RPC `stock_supply_save`. Справочники поставщиков и ставок НДС обновляет `runQuickRestoInventorySync`. Список — прежняя страница `/documents/supplies`: строки зеркала плюс акты Sheerly, склеенные по id документа.

**Tech Stack:** Next.js 15, React 19, TypeScript strict, Supabase (Postgres, RLS), `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-23-supplies-create-design.md`; контракт Quick Resto — `docs/quickresto-integration.md`, «Операции над приходной накладной».

Это план первого PR. Второй PR («оплата»: `stock_payment_accounts`, отметка и снятие, статус «Отмечена») — отдельный план после первого.

## Global Constraints

- Ветка поверх PR №944: миграция `537` применяется раньше. Миграция этого плана — `539` (перепроверить перед мержем). База PR — `main`.
- Тела пересоздаваемых функций — из `537` и `533`, `526`, `294`; `set search_path = ''`; без своих `begin/commit`; тексты `raise exception` по-русски.
- Права: `stock.create_supplies` («Своё», `station_only`), `stock.post_supplies` («Полный доступ», не на станции). При выкатке оба — должностям с `stock.post_acts`.
- Суммы — целые копейки **с НДС**; `vat_rate = 0` — «Без НДС». НДС строки = `round(amount × rate / (100 + rate))`. Сверяем `fixedTotalSum`, никогда `costPriceSum`.
- Допуск сверки — 1 копейка на строку. Не сошлось → «Не отправлена», «Сумма в Quick Resto не сошлась», фон не повторяет.
- До 100 строк, только ингредиенты; дата не в будущем и не старше года; номер — как в бумаге, «б/н» не отправляем.
- Нет остатков, техкарт, причины, плательщика.
- Закупочные цены не видит никто без `stock.post_supplies` / `finance.view_transactions`, кроме автора своей накладной; связанные расходы — только с финансовыми правами. Закрывает база.
- Репозиторий публичный: поставщики, суммы и люди в тестах, справке и картинках выдуманные.
- На проде ничего не создаём: проба — после PR, с отдельным «да» владельца.
- Прежние тесты актов проходят без изменения ожиданий.

## Review Focus

1. Количество с запятой и сумма с пробелами («1 234,50», «0,005») — читаются верно, а не ×100 и не 0 (Task 2).
2. Quick Resto принял строку, но записал другую сумму или НДС — накладная не проводится и черновики не множатся каждые 10 минут (Task 4, 5).
3. Исправили только поставщика, номер или цену — изменение доходит до Quick Resto, а не «уже отправлено» (Task 4).
4. Поставщика убрали в Quick Resto, пока форма открыта, — понятный отказ, введённое не теряется (Task 1, 6).
5. Накладная уже пришла в зеркало — в списке одна строка, сумма месяца не задвоена; отклонённая в сумму не входит (Task 7).

## Файлы

| Файл | За что отвечает |
| --- | --- |
| `supabase/migrations/539_stock_supplies.sql` | вид, колонки, справочники, права, `stock_supply_save`, чтение, журнал |
| `supabase/tests/stock_supplies.sql` | права, отказы, повтор ключа, закрытые цены |
| `src/lib/stock/acts/supply.ts` | деньги, НДС, правила формы, черновик (без сервера) |
| `src/lib/stock/acts/supply-sync.ts` | справочники поставщиков и ставок |
| `src/lib/stock/acts/supply-doc.ts` | тело шапки и строки, сверка документа |
| `src/lib/integrations/quickresto/client.ts` | обёртки `*IncomingInvoice*` |
| `send.ts`, `post.ts`, `reconcile.ts`, `runtime.ts`, `ports.ts`, `card.ts`, `form.ts` | ветки вида `supply` |
| `documents/supplies/supply-actions.ts` | действия накладной |
| `documents/supplies/_components/supply-sheet.tsx`, `supply-lines.tsx`, `supply-card.tsx` | форма и карточка |
| `src/lib/supplies/merge.ts` | склейка зеркала и актов |

---

### Task 1: Миграция 539

**Files:** Create `supabase/migrations/539_stock_supplies.sql`, `supabase/tests/stock_supplies.sql`; Modify `src/types/database.ts` (точечно).

**Interfaces — Produces:**
- `stock_acts.supplier_external_id text`, `.supplier_name text`, `.supplier_number text` (`''` — «Без номера»), `.send_hold boolean not null default false` (ждёт человека); check: у `supply` все три не null, у прочих null.
- `stock_act_lines.amount_cents bigint`, `.vat_rate numeric`.
- `stock_suppliers(account_id, external_id, class_name, title, deleted, synced_at)`, `stock_vat_rates(account_id, external_id, value, deleted)`; читает участник аккаунта с правом на накладные, пишет service role.
- `public.stock_supply_save(p_venue_id uuid, p_act_id uuid, p_expected_revision int, p_request_key uuid, p_payload jsonb) returns jsonb` — форма ответа как у `stock_act_save`. `p_payload`: `{occurredAt, storeExternalId, supplierExternalId, supplierNumber, comment, lines:[{ingredientId, quantity, amountCents, vatRate}], photos}`.
- `private.stock_act_permission('supply', …)` → `stock.create_supplies` / `stock.post_supplies`.
- `private.supply_scope` пускает и `stock.post_supplies`; `supply_list` / `supply_detail` без `finance.view_transactions` отдают связанные расходы пустыми.
- `stock_act_record_send` понимает `hold: true` → `send_hold`; сохранение и удачная отправка снимают.
- `stock_act_mark_unposted` отказывает, если у документа есть связанный расход или отметка оплаты: «Сначала снимите оплату».

- [ ] **Step 1:** тест `stock_supplies.sql` (в транзакции с `rollback`, по образцу `stock_acts_processing.sql`): автор с `create_supplies` сохраняет и видит свою, чужую не видит; без права — отказ; чужие поставщик и склад, удалённый поставщик, полуфабрикат, ставка не из списка, отрицательная сумма, 101 строка, будущая дата — отказ; повтор ключа — та же запись; check: `supplier_*` у списания и `amount_cents` у приготовления отклоняются; `post_supplies` видит все и не видит связанный расход; журнал накладной с одним `org.view_audit` — 0 строк, с `stock.post_supplies` — есть; станция: `create_supplies` действует, `post_supplies` нет.
- [ ] **Step 2:** прогнать — падает на отсутствующей функции.
- [ ] **Step 3:** написать миграцию, в конце `do $$` проверка прав и списка `station_only`.
- [ ] **Step 4:** применить локально `psql -1`, прогнать новый и все `stock_acts_*.sql`, `supplies*.sql` — без ошибок.
- [ ] **Step 5:** типы, commit.

### Task 2: Правила накладной

**Files:** Create `src/lib/stock/acts/supply.ts`, `supply.test.mts`; Modify `form.ts` (`ActKind`, подписи, права, `ACT_SECTION.supply` → `/documents/supplies`), `ports.ts` (`StockActKind`), `card.ts`.

**Interfaces — Produces:**
- `parseMoneyCents(text: string): number | null`, `vatCents(amountCents: number, rate: number): number`, `unitPriceText(amountCents: number, quantity: number | null): string | null`
- `type SupplyLineDraft = { key: string; product: …; quantity: string; amount: string; vatRate: number }`, `type SupplyDraft`, `supplyIssues(draft: SupplyDraft, now: number): SupplyIssues`, `supplyTotals(lines): { amountCents: number; vatCents: number }`, `readSupplyDraft(raw: unknown): SupplyDraft | null`
- карточка: `StockActCard.supply: { supplierName: string; number: string | null; storeTitle: string; amountCents: number; vatCents: number } | null`, у строки `amountCents`, `vatRate`.

- [ ] **Step 1: тест**

```ts
assert.equal(parseMoneyCents("1 234,50"), 123450);
assert.equal(parseMoneyCents("1234.5"), 123450);
assert.equal(parseMoneyCents("0"), 0);
assert.equal(parseMoneyCents("12,345"), null);
assert.equal(parseMoneyCents("-1"), null);
assert.equal(vatCents(12640, 10), 1149);
assert.equal(vatCents(10000, 22), 1803);
assert.equal(vatCents(10000, 0), 0);
assert.deepEqual(supplyTotals([{ amountCents: 12640, vatRate: 10 }, { amountCents: 10000, vatRate: 22 }]), { amountCents: 22640, vatCents: 2952 });
```
и проблемы формы: нет поставщика, нет номера без галочки, «б/н» в номере, будущая дата, пустые строки, 101 строка.
- [ ] **Step 2–4:** упал → написать → прошёл вместе с `src/lib/stock/**/*.test.mts`.
- [ ] **Step 5:** commit.

### Task 3: Справочники

**Files:** Create `supply-sync.ts`, `supply-sync.test.mts`; Modify `client.ts` (`listProviders`, `listVatRates`), `src/lib/inventory/quickresto-sync.ts`.

**Interfaces — Produces:** `diffDirectory<T extends {externalId: string}>(current, incoming): { upsert: T[]; remove: string[] }`; `syncSupplyDirectories(admin, { accountId, auth }): Promise<string[]>` (предупреждения). `client.listProviders(auth): Promise<{externalId, className, title}[]>`, `client.listVatRates(auth): Promise<{externalId, value}[]>`.

- [ ] **Step 1: тест:** пустой ответ → `remove` пуст; пропал один → `remove: ["2"]`; переименован → `upsert`; без изменений → оба пусты; имя из `shortName`, иначе `fullName`, иначе «Поставщик №id».
- [ ] **Step 2–5:** упал → написать (сбой справочника — предупреждение, остальной синк идёт) → прошёл → commit.

### Task 4: Отправка

**Files:** Create `supply-doc.ts`, `supply-doc.test.mts`; Modify `client.ts`, `qr-body.ts`, `send.ts`, `ports.ts`, `runtime.ts`; Test `send.test.mts`, `client`-тесты рядом.

**Interfaces — Produces:**
- `supplyHeaderBody(input): Record<string, unknown>`, `supplyItemBody(line, invoiceId): Record<string, unknown>`
- `supplySums(amountCents, rate, quantity): { fixedTotalSum; fixedTotalSumWithoutVat; fixedVatSum; priceWithVat; price }`
- `supplyMismatch(expected: SupplyExpected, doc: QrSupplyDoc): "fields" | "sums" | null`
- `SUPPLY_SUM_ERROR = "Сумма в Quick Resto не сошлась"`; `SendDocRecord.hold?: boolean`.

- [ ] **Step 1: тесты `supply-doc`:** 126,40 при 10 % и 2 кг → `fixedTotalSum 126.4`, `fixedVatSum 11.49`, `fixedTotalSumWithoutVat 114.91`, `priceWithVat 63.2`; ставка 0 → НДС 0, `vat.id` ставки 0; расхождение 1 коп. — `null`, 2 коп. — `"sums"`; весь НДС в сумме — `"sums"`; другой поставщик, номер, склад — `"fields"`.
- [ ] **Step 2: тесты `send`** (порт-заглушка, как у приготовления): свой номер поставщика уходит без `preinit`; «Без номера» — `preinit`; исправлен только поставщик / только сумма → черновик пересоздан; сумма не сошлась → `send_failed`, `hold: true`, текст `SUPPLY_SUM_ERROR`, созданный черновик удалён; повтор после обрыва находит документ по метке, второго нет.
- [ ] **Step 3–5:** упали → написать; в `client.ts` добавить строку прихода в список пауз и `MARKED_INVOICES` → прошли → commit.

### Task 5: Проведение, отмена, сверка

**Files:** Modify `post.ts`, `reconcile.ts`, `runtime.ts`, `audit-details.ts`, `src/lib/supplies/sync.ts`; Test `post.test.mts`, `reconcile.test.mts`, `src/lib/supplies/sync.test.mts`.

**Interfaces — Produces:** `needsSend` не берёт `sendHold`; `listReconcileActs` отдаёт проведённые накладные, у которых зеркало показывает `processed = false` или `source_missing`; после записи — `supply_enqueue`.

- [ ] **Step 1: тесты:** проведение без остатков и техкарт; перед проведением суммы сверяются снова, расхождение — отказ; `sendHold` не повторяется ни через 10 минут, ни через сутки; ручной повтор снимает; проведённая, в Quick Resto отменена → `pending`; удалена → `deleted`; два разных прохода зеркала → повтор, а не ошибка.
- [ ] **Step 2–5:** упали → написать → прошли → commit.

### Task 6: Действия и форма

**Files:** Create `documents/supplies/supply-actions.ts`, `_components/supply-sheet.tsx`, `supply-lines.tsx`, `supply-card.tsx`; Modify `writeoffs/acts-actions.ts` (общие команды принимают `supply`), `permission-modules.ts`, `pending*.ts`, `nav-sections.ts`, `palette-actions.ts`, `attention.ts`, `station-nav.ts`.

**Interfaces — Produces:** `loadSupplyFormOptions(venueId)`: `{ suppliers: {externalId, title, recent}[]; stores; rates: number[]; defaults: Record<supplierId, {storeExternalId, vatRate}>; defaultStoreId; canPost; unavailable: string | null }`; `saveSupplyAct(input)`; `findSupplyNumber(venueId, number, exceptActId): { title: string; date: string } | null`; `refreshSupplyDirectories(venueId)`.

- [ ] **Step 1:** тесты прав: `permission-modules` и `permission-templates` знают оба кода, счётчик ждущих считает `supply` только с `post_supplies`; упали → правка → прошли.
- [ ] **Step 2:** действия через `actionResult`, форма через `deploySafe`, `useDeployDraft("stock.supply", …)`, один ключ на открытую форму; отказ базы (удалённый поставщик) остаётся в форме с введённым.
- [ ] **Step 3:** форма и карточка по спеке («Форма»), телефон — карточка в две линии, итог закреплён.
- [ ] **Step 4:** `tsc`, lint, вручную на локальном стенде; commit.

### Task 7: Список и журнал

**Files:** Create `src/lib/supplies/merge.ts`, `merge.test.mts`; Modify `supplies/page.tsx`, `actions.ts`, `supplies-client.tsx`, `src/lib/audit/stock-acts-text.ts` + тест.

**Interfaces — Produces:** `mergeSupplies(mirror: SupplyRow[], acts: StockActCard[]): SupplyListItem[]`, `supplyMonthTotal(items): number`; `SupplyListItem = { key; row: SupplyRow | null; act: StockActCard | null }`.

- [ ] **Step 1: тест:** документ в обоих — одна строка с `act` и `row`; только акт — строка сразу; отклонённая и неотправленная не в сумме; сумма не задвоена.
- [ ] **Step 2:** упал → написать → прошёл.
- [ ] **Step 3:** страница открывается с `stock.create_supplies` / `post_supplies`; без «видеть все» — свои за 30 дней; фильтры «Ждут проведения», «Мои»; фразы журнала с поставщиком и суммой; commit.

### Task 8: Справка, «Что нового», CLAUDE.md, проверки

- [ ] `docs/handbook/documents/supplies.md`, `people/roles.md`, `org/audit.md`; `src/content/station-news/` со слайдом и картинкой; раздел в `CLAUDE.md`; `docs/README.md` при необходимости.
- [ ] Набор CI: `tsc --noEmit`, `pnpm lint`, `scripts/test-*`, `node --test` по `src/lib/stock`, `src/lib/inventory`, `src/lib/supplies`, `src/lib/audit`; SQL-тесты.
- [ ] Экраны: компьютер и 375 px — автор, проводящий, станция.
- [ ] Ревью свежим агентом, все находки исправить; push, PR на `main` («зависит от PR 944»).
