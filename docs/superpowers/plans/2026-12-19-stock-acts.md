# Акты в Sheerly — план реализации (заход I: списание; дорожная карта II–III)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Сотрудник оформляет акт списания в Sheerly (телефон или станция), акт сразу уходит в Quick Resto черновиком, ответственный видит плашку и проводит его вместе с «кто платит».

**Architecture:** Своя таблица актов — источник правды для актов из Sheerly; запись в Quick Resto — back-office клиентом по схеме актов инвентаризации (`withBackOfficeSession`). Сбой Quick Resto не теряет акт: статус `send_failed`, досылка и сверка статусов — шаг общего тика `/api/cron/sales-shifts`. Плательщик сохраняется в акте и применяется к существующему разнесению `writeoff_pool_assignments`, как только акт появляется в зеркале `stock_writeoff_documents`.

**Tech Stack:** Next.js 15 (server actions), Supabase (Postgres RPC SECURITY DEFINER, RLS), `node:test` для чистой логики, SQL-тесты в `supabase/tests/`.

**Spec:** `docs/superpowers/specs/2026-12-19-stock-acts-design.md`

## Global Constraints

- Тексты интерфейса и `raise exception` — по-русски; server action не бросает текст пользователю — `actionResult(fn, "<fallback>")` + `unwrapAction` (`src/lib/actions/result.ts`).
- Каждая `create or replace function` в `public` — с `set search_path = public, pg_catalog`; `(select auth.uid())` в RLS; одна permissive-политика на пару (роль, действие).
- Новые таблицы: `account_id` + `unique(account_id,id)` + композитные FK (`docs/CONVENTIONS.md`); композитный FK — композитный индекс.
- Миграция с GRANT/REVOKE и правами станции проверяет результат (`has_function_privilege`, набор `station_only` — `raise exception` при расхождении), как 463/497.
- Номера миграций: взять следующие после `ls supabase/migrations | tail -1` **и** `git ls-tree origin/main supabase/migrations` (сейчас последняя 523 → 524, 525), перепроверить перед мержем.
- Quick Resto: `timeZone` = `backOfficeTimeZoneParam` пояса заведения (`src/lib/inventory/act-date.ts`), не 0; запись не повторяется вслепую; строки — по одной через очередь клиента; маркер `Sheerly:<act id>` в `comment`.
- Права: `stock.create_acts` («Оформлять списания и приготовления», station_only), `stock.create_processing` («Оформлять переработку», station_only, задел под III — код и выдача создаются в I), `stock.post_acts` («Проводить акты»); разнесение — существующее `inventory.assign_writeoff_pool`.
- Новая пишущая форма: `deploySafe(...)`, `useDeployDraft("stock.act", open, data)`, ключ запроса на открытую форму (`request_key`), повтор с тем же ключом отвечает тем же актом.
- PostgREST режет до 1000 строк — каталог и длинные списки через `fetchAllRows` / `chunk`.
- Картинки — `mediaUrl()` (`src/lib/storage/media.ts`), не подписанные ссылки.
- В «Что нового» станции и справке — только выдуманные сотрудники и позиции.

## Review Focus

1. **Двойное нажатие «Отправить» / повтор после обрыва сети** — ожидается один акт в Sheerly и один в Quick Resto. Тест: `stock_act_save` с тем же `request_key` дважды → тот же `id`; `sendStockAct` для акта с уже записанным `qr_external_id` не создаёт второй документ (Task 2, Task 5).
2. **Quick Resto недоступен или отвечает таймаутом при сохранении** — акт сохранён у нас со статусом «Не отправлен», сотрудник видит это, досыльщик сначала ищет акт по маркеру `Sheerly:<id>` и только потом создаёт. Тест: `sendStockAct` с клиентом, бросающим таймаут после create → статус `send_unknown`; следующий запуск находит по маркеру (Task 5).
3. **Акт провели или удалили прямо в Quick Resto** — плашка не считает его, «Провести» не вызывает ошибку Quick Resto. Тест: сверка статусов переводит `pending` → `posted`/`deleted` по ответу `read` (Task 5).
4. **Строки с разными причинами/складами в одном акте** — уходят несколькими актами Quick Resto, проводятся/отклоняются все вместе. Тест: `planQrDocuments` группирует по `(storeExternalId, reasonExternalId)` (Task 3); проведение — все документы (Task 5).
5. **Чужой акт и права** — сотрудник без `stock.post_acts` не видит и не правит чужие акты, на станции работает от вошедшего по ПИНу; проведённый акт автор не правит. SQL-тест прав (Task 2).

---

## Task 0: Проверка записи акта списания в Quick Resto (боевой аккаунт, тестовый акт)

Выполняет человек-исполнитель с владельцем на связи: **перед первым вызовом записи спросить у владельца «да» в чате** (запись на боевой Quick Resto). Без этого задача не начинается.

**Files:**
- Modify: `docs/quickresto-integration.md` (таблица «Операции над актом списания (backoffice)», рядом с инвентаризацией)

- [ ] **Step 1:** Через временный скрипт в scratchpad (не в репо) на back-office `withBackOfficeSession`-авторизации пройти: `warehouse.documents.discard/preinit?className=…DiscardInvoice` (есть ли номер «АС…»?) → `create` (тело из спеки, раздел «Справка: Quick Resto», `customerType:'SPECIAL'`, причина «Прочее», `comment:'Sheerly:test'`, `timeZone=-180`) → `warehouse.documents.items.discard/create` одной строкой (дешёвый ингредиент, 0.001) → `read` (проверить `invoiceDate`, кириллицу в `comment`, `storeQuantity` строки) → `update` на `customerType:'EMPLOYEE'` + `operator` (тело — из back-office `read`) → `read` → `remove` (непроведённым, **не проводить**).
- [ ] **Step 2:** Зафиксировать в `docs/quickresto-integration.md`: пути, обязательные поля, нужен ли `\uXXXX`, как найти акт по `comment` (фильтр `list`), поведение `update` корреспондента, дата с −180. Дату проверки — 2026-12-xx.
- [ ] **Step 3: Commit** `docs: Quick Resto — запись акта списания (проверено на тестовом акте)`

## Task 1: Схема и права (миграция 524)

**Files:**
- Create: `supabase/migrations/524_stock_acts.sql`
- Create: `supabase/tests/stock_acts_schema.sql`

**Interfaces — Produces (таблицы):**
- `public.stock_acts(id, account_id, venue_id, kind text check in ('writeoff','cooking','processing'), status text check in ('saved','send_failed','send_unknown','pending','posting','posted','rejected','deleted'), business_date date, occurred_at timestamptz, comment text, created_by uuid → profiles, request_key uuid, posted_by/posted_at, rejected_by/rejected_at/reject_reason, payer_pool text check in ('shared','department','personal','excluded'), payer_key uuid, payer_applied_at timestamptz, last_error text, revision int, created_at, updated_at)`; `unique(account_id,id)`, `unique(venue_id, created_by, request_key)`, FK `(account_id,venue_id) → venues(account_id,id)`.
- `public.stock_act_lines(id, account_id, act_id, position int, role text check in ('out','in'), product_id uuid → ingredients, product_name text, unit_name text, measure_unit_id int, quantity numeric check > 0 and <= 10000, reason_external_id bigint null, my_fault bool default false, store_external_id bigint)`; FK `(account_id,act_id) → stock_acts`, on delete cascade.
- `public.stock_act_photos(id, account_id, act_id, line_id null, file_id → account_files, position int)`.
- `public.stock_act_qr_docs(id, account_id, act_id, store_external_id bigint, reason_external_id bigint null, qr_external_id bigint null, qr_number text, processed bool default false, deleted bool default false, synced_at)`; `unique(account_id, qr_external_id)`.
- `public.stock_discard_reasons(account_id, venue_id, external_id bigint, title text, withdraw bool, deleted bool, hidden bool default false, photo_required bool default true, synced_at)`, PK `(venue_id, external_id)`.
- `public.stock_store_rules(account_id, venue_id, default_store_external_id bigint, category_rules jsonb default '[]')` — `[{groupId: uuid, storeExternalId: number}]`, PK `venue_id`.
- Права в `public.permissions` (модуль «Документы»): `stock.create_acts`, `stock.create_processing`, `stock.post_acts`; `station_only = true` у первых двух; выдача по умолчанию: `stock.create_acts` — всем `venue_roles`, `stock.post_acts` и `stock.create_processing` — ролям с `inventory.adjust_results` (паттерн выдачи — 308, строки 18–40).
- RLS: чтение актов/строк/фото — `has_permission('stock.post_acts')` в активном заведении **или** `created_by = (select auth.uid())`; прямых INSERT/UPDATE/DELETE нет (только RPC). Причины и правила складов — чтение за `stock.create_acts` или `stock.post_acts`, запись — RPC за `org.manage_venues`.

- [ ] **Step 1: Write the failing SQL test** `supabase/tests/stock_acts_schema.sql`: набор `station_only` = прежние 12 + `stock.create_acts`, `stock.create_processing` (14 кодов); у роли с `inventory.adjust_results` есть `stock.post_acts`; `has_table_privilege('authenticated','public.stock_acts','INSERT')` = false.
- [ ] **Step 2:** `pnpm db:reset` и прогон теста → FAIL (таблиц нет).
- [ ] **Step 3:** Написать миграцию; в конце — проверки набора станции и привилегий с `raise exception`, как 497.
- [ ] **Step 4:** `pnpm db:reset` + тест → PASS. `pnpm regen:types` (или ручная вставка блоков в `src/types/database.ts`, см. CLAUDE.md).
- [ ] **Step 5: Commit** `Акты: таблицы и права (524)`

## Task 2: RPC актов (миграция 525)

**Files:**
- Create: `supabase/migrations/525_stock_acts_rpc.sql`
- Create: `supabase/tests/stock_acts_rpc.sql`

**Interfaces — Produces:**
- `public.stock_act_save(p_venue uuid, p_act uuid null, p_revision int null, p_request_key uuid, p_kind text, p_comment text, p_lines jsonb) returns jsonb` → `{id, revision, repeated bool}`. Строка `p_lines`: `{productId, quantity, reasonExternalId, myFault, photoFileIds[]}`. Создание — `stock.create_acts` (на станции — по `ws_context`); правка — автор, пока `status in ('saved','send_failed','send_unknown','pending')`, или `stock.post_acts`. Снимки названия/единицы и `store_external_id` (по `stock_store_rules`: правило группы позиции, иначе склад по умолчанию) — в базе. Повтор с тем же `request_key` и тем же вводом → прежний ответ с `repeated:true`. Проверки: позиция того же аккаунта, не в архиве; для `writeoff` причина видимая (`not hidden and withdraw and not deleted`); фото обязательно, если `photo_required` причины. Дата — рабочая дата заведения (`crm_business_date`-подобная функция заведения; при отсутствии — дата в поясе заведения).
- `public.stock_act_delete(p_act uuid, p_revision int) returns void` — автор до проведения или `stock.post_acts`; ставит `status='deleted'`, возвращает список `qr_external_id` для удаления в Quick Resto (через `stock_act_qr_docs`).
- `public.stock_act_reject(p_act uuid, p_revision int, p_reason text) returns void` — `stock.post_acts`, причина обязательна (≤ 500).
- `public.stock_act_set_payer(p_act uuid, p_pool text, p_key uuid) returns void` — `stock.post_acts` **и** `inventory.assign_writeoff_pool`; валидация как в `set_writeoff_pool` (368, строки 76–110).
- `public.stock_act_mark_posting(p_act uuid, p_revision int) returns jsonb` / `public.stock_act_mark_posted(p_act uuid) returns void` — `stock.post_acts`; `posting` блокирует правку.
- Сервисные (execute отозван у `anon, authenticated`, проверка в миграции): `private.stock_act_record_send(p_act uuid, p_docs jsonb, p_status text, p_error text)`, `private.stock_act_apply_payer(p_qr_external_id bigint)`.
- Триггер `after insert or update of version on public.stock_writeoff_documents` → `private.stock_act_apply_payer(new.external_id)`: если у связанного акта задан плательщик и `payer_applied_at is null`, пишет `writeoff_pool_assignments` тем же путём, что `set_writeoff_pool` (без проверки прав пользователя, с `actor = posted_by`), ставит `payer_applied_at`. При `stock_act_set_payer` для уже зеркалированного акта — применить сразу.
- `public.stock_acts_pending(p_venue uuid) returns jsonb` → `{count, oldestAt}` — `stock.post_acts`; считает `status in ('pending','send_failed','send_unknown')`, `kind in ('writeoff','cooking')`.
- Журнал: `log_audit` с кодами `stock.acts.{created,updated,deleted,rejected,payer_set,posted,unposted,send_failed}`; одна запись на команду.

- [ ] **Step 1: Write the failing SQL test** `supabase/tests/stock_acts_rpc.sql`: (а) повтор `stock_act_save` с тем же ключом → тот же `id`, `repeated=true`; (б) пользователь без `stock.post_acts` не читает чужой акт (`set local role authenticated` + `request.jwt.claims`), читает свой; (в) автор не правит акт в статусе `posted` («Акт уже проведён»); (г) скрытая причина отклоняется; (д) без фото при `photo_required` — «Приложите фото»; (е) вставка строки в `stock_writeoff_documents` с `external_id` из `stock_act_qr_docs` при заданном плательщике создаёт `writeoff_pool_assignments`; (ж) `has_function_privilege('authenticated','private.stock_act_record_send(uuid,jsonb,text,text)','execute')` = false. Права проверять через `has_function_privilege`, отозванные функции под ролью не вызывать (segfault локального образа, CLAUDE.md).
- [ ] **Step 2:** прогон → FAIL.
- [ ] **Step 3:** Написать миграцию 525.
- [ ] **Step 4:** `pnpm db:reset` + оба SQL-теста → PASS.
- [ ] **Step 5: Commit** `Акты: команды базы, плательщик и журнал (525)`

## Task 3: Чистая логика актов

**Files:**
- Create: `src/lib/stock/acts/plan.ts`, `src/lib/stock/acts/plan.test.mts`
- Create: `src/lib/stock/acts/payer-hint.ts`, `src/lib/stock/acts/payer-hint.test.mts`
- Create: `src/lib/stock/acts/qr-body.ts`, `src/lib/stock/acts/qr-body.test.mts`

**Interfaces — Produces:**
- `type ActLine = { id: string; productExternalId: number; productClass: string; measureUnitId: number; quantity: number; reasonExternalId: number | null; storeExternalId: number }`
- `planQrDocuments(lines: ActLine[]): Array<{ storeExternalId: number; reasonExternalId: number | null; lineIds: string[] }>` — группы по `(storeExternalId, reasonExternalId)` в порядке первого появления.
- `payerHint(input: { myFault: boolean; authorEmployeeId: string | null; reasonTitle: string | null; rules: { teamReasons: string[]; masterReasons: string[] }; mastersDepartmentId: string | null }): { pool: "shared" | "department" | "personal" | "excluded" | null; key: string | null }` — «по моей вине» с найденным сотрудником → `personal`; причина из `teamReasons` → `shared`; из `masterReasons` → `department` (если подразделение однозначно, иначе `null`); иначе `excluded`. Сравнение причин — тем же `same()`, что `writeoffKind` (`src/lib/stock/writeoffs.ts`) — вынести его в экспорт, не копировать.
- `discardInvoiceBody(input: { number: string | null; invoiceDate: number; reason: { id: number; description: string; raw: unknown }; storeExternalId: number; storeTitle: string; actId: string; comment: string | null }): object` и `discardItemBody(product: unknown, quantity: number): object` — тела из спеки («Справка: Quick Resto») с поправками Task 0; `comment` = `Sheerly:<actId>` + пробел + комментарий сотрудника.
- `actMarker(actId: string): string` → `"Sheerly:" + actId`; `findMarker(comment: string | null): string | null`.

- [ ] **Step 1: Write the failing tests:** `planQrDocuments` — три строки (склад 1/причина 8, склад 1/причина 6, склад 1/причина 8) → две группы `[{1,8,[a,c]},{1,6,[b]}]`; табак на складе 16 отдельной группой. `payerHint` — `myFault:true` → `{pool:"personal", key:authorEmployeeId}`; `myFault:true, authorEmployeeId:null` → `{pool:null,key:null}`; причина «Бой посуды» в `teamReasons` → `shared`; неизвестная причина → `excluded`. `discardInvoiceBody` — `customerType:"SPECIAL"`, `processed:false`, `comment` начинается с `Sheerly:`, `invoiceDate` как передан. `findMarker("Sheerly:abc разбил")` → `"abc"`.
- [ ] **Step 2:** `node --test --experimental-strip-types "src/lib/stock/acts/*.test.mts"` → FAIL.
- [ ] **Step 3:** Реализовать.
- [ ] **Step 4:** Тот же прогон → PASS. Добавить `src/lib/stock/acts` в шаг `node --test` CI (`.github/workflows/ci.yml`, рядом с `src/lib/stock`) — если CI уже гоняет `src/lib/stock/**`, ничего не менять.
- [ ] **Step 5: Commit** `Акты: раскладка по документам Quick Resto и подсказка плательщика`

## Task 4: Клиент Quick Resto и синхронизация причин

**Files:**
- Modify: `src/lib/integrations/quickresto/client.ts` (рядом с discard-чтением, строка ~1546)
- Create: `src/lib/stock/acts/reasons-sync.ts`, `src/lib/stock/acts/reasons-sync.test.mts`
- Modify: `src/lib/inventory/quickresto-sync.ts` (`runQuickRestoInventorySync` — вызвать синк причин после номенклатуры)

**Interfaces — Produces** (все принимают `{ layerName, baseUrl?, authorization, timeZoneOffset }` как функции инвентаризации):
- `createDiscardInvoiceBackOffice(input & { body: object }): Promise<{ id: number; documentNumber: string }>`
- `createDiscardItemBackOffice(input & { documentId: number; body: object }): Promise<{ id: number }>`
- `readDiscardInvoiceBackOffice(input & { documentId: number }): Promise<QuickRestoDiscardInvoice>` (тип: `id, version, documentNumber, processed, processingState, deleted, comment, invoiceItems[{id, product{id}, actualAmount, storeQuantity}]`)
- `findDiscardByMarkerBackOffice(input & { marker: string; since: number }): Promise<QuickRestoDiscardInvoice | null>`
- `updateDiscardCustomerBackOffice(input & { document: QuickRestoDiscardInvoice; employeeExternalId: number }): Promise<void>`
- `processDiscardInvoiceBackOffice` / `unprocessDiscardInvoiceBackOffice(input & { documentId: number })` — через общий `runDocumentAction(module, …)`: обобщить `runInventoryDocumentAction` параметром модуля, не копировать.
- `removeDiscardInvoiceBackOffice(input & { document: QuickRestoDiscardInvoice })` — через `callQuickRestoBackOfficeRemove`.
- `listDiscardReasons(publicApiInput): Promise<Array<{ id: number; description: string; withdrawFromStore: boolean; deleted: boolean }>>` — `core.dictionaries.orderdiscardreasons` public API.
- `syncDiscardReasons(admin, { accountId, venueId, reasons }): Promise<{ added: number; changed: number }>` — upsert в `stock_discard_reasons`, `hidden`/`photo_required` не трогает; новая причина «Расходные материалы» получает `photo_required=false`.

- [ ] **Step 1: Write the failing test** `reasons-sync.test.mts` для чистой части `diffReasons(current, incoming)` → `{ upserts, unchanged }`: изменённое название обновляется, `hidden` сохраняется, новая «Расходные материалы» — `photoRequired:false`.
- [ ] **Step 2:** прогон → FAIL.
- [ ] **Step 3:** Реализовать клиент и синк (пауза между строками — очередь клиента, как `createInventoryItemBackOffice`; 429 на create не повторять).
- [ ] **Step 4:** тест → PASS; `pnpm exec tsc --noEmit` → без ошибок.
- [ ] **Step 5: Commit** `Quick Resto: запись актов списания и справочник причин`

## Task 5: Отправка, проведение и фоновая сверка

**Files:**
- Create: `src/lib/stock/acts/send.ts`, `src/lib/stock/acts/send.test.mts`
- Create: `src/lib/stock/acts/post.ts`, `src/lib/stock/acts/post.test.mts`
- Create: `src/lib/stock/acts/reconcile.ts`
- Modify: `src/app/api/cron/sales-shifts/route.ts` — шаг `stockActs` после синка инвентаря (не полоса, не свой таймер; дедлайн тика соблюдать)

**Interfaces:**
- Consumes: Task 3 (`planQrDocuments`, `discardInvoiceBody`, `discardItemBody`, `actMarker`), Task 4 (клиент), Task 2 (`private.stock_act_record_send`).
- Produces:
  - `type QrPort` — интерфейс клиента (create/createItem/read/findByMarker/updateCustomer/process/unprocess/remove), чтобы тесты подменяли Quick Resto.
  - `sendStockAct(deps: { admin; port: QrPort; now: () => number }, actId: string): Promise<{ status: "pending" | "send_failed" | "send_unknown"; error?: string }>` — для каждой группы `planQrDocuments`: если у `stock_act_qr_docs` уже есть `qr_external_id` — пропустить; при `send_unknown` сначала `findByMarker`; create → строки → `read` проверка числа строк; таймаут/обрыв после create → `send_unknown`, ошибка до create → `send_failed`. Итог — `record_send`.
  - `syncStockActEdits(deps, actId)` — правка непроведённого: удалить/добавить/обновить строки черновиков по разнице (группа исчезла → `remove` документа).
  - `postStockAct(deps, actId: string, revision: number): Promise<{ ok: true; shortages: Array<{ name: string; before: number; after: number }> } | { ok: false; error: string }>` — `mark_posting` → для документов: если `payer_pool='personal'` и у сотрудника есть `payroll_employees.quickresto_id` → `updateCustomer` → `process` → `read` (`processed`) → `mark_posted` → запросить обновление зеркала месяца (`request` как у кнопки обновления журнала, RPC из 285). Частичный сбой: проведённые документы помечаются `processed`, акт остаётся `posting` с `last_error`; повтор продолжает с непроведённых.
  - `unpostStockAct(deps, actId)` — `unprocess`, ждать `UNPROCESSED` (до 5 с, как инвентаризация), статус `pending`, журнал `unposted`.
  - `reconcileStockActs(deps, venueId)` — для актов `pending|posting` старше 2 мин: `read` документов; `processed` у всех → `posted` (posted_by null, журнал «проведён в Quick Resto»); `deleted` у всех → `deleted`. Плюс досылка `send_failed|send_unknown` (не чаще раза в 10 мин на акт, `updated_at`).
- [ ] **Step 1: Write the failing tests** (`send.test.mts`, `post.test.mts`) с фейковым `QrPort`: двойной вызов `sendStockAct` → один `create`; таймаут после `create` → `send_unknown`, второй вызов находит по маркеру и не создаёт; две группы → два документа; `postStockAct` при `processed:false` после `process` → `ok:false`; `personal` с `quickresto_id` → `updateCustomer` перед `process`; без `quickresto_id` → без `updateCustomer`, проведение идёт; недостаток остатка (`storeQuantity < quantity`) → `shortages` с `before/after`, проведение не блокирует.
- [ ] **Step 2:** прогон → FAIL.
- [ ] **Step 3:** Реализовать; шаг в `route.ts` ловит ошибки шага и не роняет тик.
- [ ] **Step 4:** тесты → PASS; `tsc` → чисто.
- [ ] **Step 5: Commit** `Акты: отправка в Quick Resto, проведение и фоновая сверка`

## Task 6: Server actions и фото

**Files:**
- Create: `src/app/(dashboard)/documents/writeoffs/acts-actions.ts` (`"use server"`)
- Create: `src/lib/stock/acts/photos.ts` (загрузка в приватный бакет через `account_files`, как фото задач графика; превью — `mediaUrl`)

**Interfaces — Produces** (все через `actionResult(..., "<fallback>")`, клиент — `deploySafe` + `unwrapAction`):
- `saveStockAct(input: { venueId: string; actId?: string; revision?: number; requestKey: string; kind: "writeoff"; comment: string | null; lines: Array<{ productId: string; quantity: number; reasonExternalId: number | null; myFault: boolean; photoFileIds: string[] }> }): Promise<{ id: string; status: string; repeated: boolean }>` — `stock_act_save`, затем `sendStockAct` / `syncStockActEdits`; ответ отдаётся и при `send_failed` (сотрудник видит «Не отправлен в Quick Resto, отправим сами»).
- `uploadStockActPhoto(form: FormData): Promise<{ fileId: string; url: string }>` — jpeg/png/webp/heic до 10 МБ.
- `deleteStockAct(actId: string, revision: number)`, `rejectStockAct(actId, revision, reason)`, `postStockActAction(actId, revision, payer: { pool; key } | null)`, `unpostStockActAction(actId)`, `retrySendStockAct(actId)`.
- `loadStockActsQueue(venueId: string): Promise<StockActCard[]>` и `loadMyStockActs(venueId: string): Promise<StockActCard[]>` (свои за последние 30 дней) — после действия экран перечитывает данные этими действиями (правило CLAUDE.md про запись адреса во время действия).
- `loadActProducts(venueId: string, query: string): Promise<ActProductOption[]>` — `{ id, name, kind, unitName, groupName, photoUrl | null }`, без архивных, блюда только порционные (`raw_payload` `sellingType='WHOLE'`, единица «порция»), до 30 результатов, поиск без регистра и «ё».
- `type StockActCard = { id; kind; status; revision; author: { id; name; avatarUrl }; occurredAt; comment; lines: Array<{ id; name; unitName; quantity; reason: string | null; myFault; photoUrl: string | null; catalogPhotoUrl: string | null; storeBefore: number | null }>; photos: string[]; payerHint; payer; qrNumbers: string[]; lastError: string | null }`.

- [ ] **Step 1:** Написать действия; ошибки базы — через `errorText`.
- [ ] **Step 2:** `pnpm exec tsc --noEmit` и `pnpm lint` → чисто.
- [ ] **Step 3: Commit** `Акты: действия сервера и фото`

## Task 7: Форма оформления (телефон, станция, «Списания»)

**Files:**
- Create: `src/components/shared/stock-acts/act-sheet.tsx` (окно на весь экран на телефоне, боковая панель на компьютере)
- Create: `src/components/shared/stock-acts/product-picker.tsx` (поиск с крупными фото)
- Create: `src/components/shared/stock-acts/act-line-editor.tsx`
- Create: `src/components/shared/stock-acts/my-acts.tsx`
- Modify: `src/app/(dashboard)/dashboard/_components/home-header.tsx` (кнопка «Списать» при `stock.create_acts`)
- Modify: `src/lib/workstation/station-nav.ts`, `src/lib/workstation/station-paths.ts` (пункт «Списания» станции, путь `/documents/writeoffs` или отдельный `/stock/new` — выбрать один, разрешённый станции)
- Modify: `src/app/(dashboard)/documents/writeoffs/writeoffs-client.tsx` (кнопка «Оформить списание», вкладка «Мои акты»)

**Interfaces:** Consumes Task 6. Поведение — по спеке, раздел «Списание» (эскиз формы). Пустая строка по умолчанию одна; «+ Ещё позиция»; единица рядом с количеством; подсказка «0,35 = 350 г» для кг/л; причина — только видимые; флажок «По моей вине»; фото — камера (`capture="environment"`) и файл, сжатие на устройстве до ~1600 px; кнопка «Отправить» неактивна, пока нет позиции/количества/причины/обязательного фото; `useDeployDraft("stock.act", open, data)` и `useRestoredDraft` с плашкой `RESTORED_TEXT`; `requestKey` создаётся при открытии формы и хранится в черновике. Подтверждения — `ConfirmDialog`; статусы — `StatusBadge`. Мобильная вёрстка — `docs/mobile-web.md` (inputs ≥16px, `min-w-0`).

- [ ] **Step 1:** Сверстать по `docs/design-system.md`.
- [ ] **Step 2:** Проверить в браузере на локальном стенде (`<имя>.localhost`, TZ=UTC; dev-сервер через Bash в фоне): телефон 375×812 — оформить списание из двух позиций с разными причинами, фото, отправить; повторное нажатие «Отправить» — один акт; закрыть и открыть окно — черновик вернулся. Станция — вход по ПИНу, тот же сценарий. Quick Resto на локальном стенде — отключённое подключение даёт `send_failed` и надпись «Не отправлен».
- [ ] **Step 3:** `tsc`, `lint` → чисто.
- [ ] **Step 4: Commit** `Акты: форма списания на телефоне и станции`

## Task 8: Очередь ответственного, карточка, плашки

**Files:**
- Create: `src/app/(dashboard)/documents/writeoffs/_components/acts-queue.tsx`, `act-card.tsx`
- Modify: `src/app/(dashboard)/documents/writeoffs/writeoffs-client.tsx` (вкладка «Ждут проведения» + жёлтая плашка «Не проведено актов: N» по образцу «Не разнесено актов»)
- Modify: `src/app/(dashboard)/documents/writeoffs/page.tsx` (загрузка `stock_acts_pending`, права)
- Modify: `src/lib/home/attention-text.ts` (новый вид `stock_acts` после `inventory_acts`, текст «Не проведено актов: N» + «самый старый — …»), `src/lib/home/attention.ts` (сбор за `stock.post_acts`), `src/app/(dashboard)/dashboard/_components/attention-block.tsx` (иконка `ClipboardX` или иная из `lucide-react`, ссылка `/documents/writeoffs?tab=pending`), `canSeeAttention` — добавить `stock.post_acts`
- Test: `src/lib/home/attention-text.test.mts` (существующий — дописать)

- [ ] **Step 1: Write the failing test** в `attention-text.test.mts`: `stock_acts` с `count: 1` → «Не проведено актов: 1»… (склонение «акт/акта/актов» через `countRu`), с `oldestAt` вчера → «самый старый — вчера, 23:10».
- [ ] **Step 2:** прогон → FAIL; реализовать текст; → PASS.
- [ ] **Step 3:** Карточка: позиции с фото каталога и фото сотрудника (крупно по нажатию), остатки «было → станет» с жёлтым предупреждением при недостатке, «Кто платит» (поле `PoolSection`-подобное, переиспользовать `pool-section.tsx`; видно только при `inventory.assign_writeoff_pool`, иначе текст «Без разнесения»), подсказка подставлена из `payerHint` с подписью «Подставлено по причине» / «Сотрудник отметил: по моей вине»; кнопки «Провести», «Изменить», «Отклонить» (с причиной, `ConfirmDialog` тон `destructive`), у проведённых — «Отменить проведение». После любого действия — перечитать `loadStockActsQueue` (не полагаться на `revalidatePath`).
- [ ] **Step 4:** Проверка в браузере: ответственный видит плашку на главной и в «Списаниях», проводит акт с плательщиком, акт исчезает из очереди, после обновления журнала месяца строка акта разнесена; отклонённый акт автор видит «Отклонён: …».
- [ ] **Step 5:** `tsc`, `lint`, `node --test` по затронутым → чисто.
- [ ] **Step 6: Commit** `Акты: очередь проведения, карточка и плашки`

## Task 9: Настройки заведения

**Files:**
- Create: `src/app/(dashboard)/org/venues/[id]/_components/stock-acts-settings.tsx` (вкладка «Склад» карточки заведения — там, куда сейчас ведёт `?tab=inventory`)
- Modify: `supabase/migrations/525_stock_acts_rpc.sql` (до мержа) — `public.stock_acts_settings_save(p_venue uuid, p_default_store bigint, p_category_rules jsonb, p_reasons jsonb) returns void` за `org.manage_venues`, журнал `stock.acts.settings_saved`

- [ ] **Step 1:** Блок «Акты списания»: склад по умолчанию (склады заведения из `inventory_stores.local_venue_id`), исключения «категория каталога → склад» (добавить/удалить строку), список причин Quick Resto с переключателями «Показывать в форме» и «Фото обязательно».
- [ ] **Step 2:** Проверка в браузере: скрыть «Перемещение табака» — пропала из формы; категория табака → склад «Кальяны / Зал» — строка табака в акте уходит отдельным документом.
- [ ] **Step 3: Commit** `Акты: настройки склада и причин в карточке заведения`

## Task 10: Справка, «Что нового», журнал, финальная проверка

**Files:**
- Create: `docs/handbook/documents/stock-acts.md`; Modify: `docs/handbook/documents/index.md`, `docs/handbook/documents/writeoffs.md` (раздел про акты из Sheerly и «Ждут проведения»), встроенная справка `src/app/(dashboard)/documents/writeoffs/_components/writeoffs-help.tsx`
- Create: `src/content/station-news/2026-12-2x-spisaniya.ts` + строка в `index.ts`; медиа `public/station-news/<id>/` (WebP 1280×800 до 200 КБ, выдуманные позиции)
- Modify: `src/lib/audit/` — фразы для `stock.acts.*` (модуль «Номенклатура и склад» по префиксу `stock.` — проверить `modules.ts`), тест фраз, если в соседних есть
- Modify: `CLAUDE.md` — короткий абзац «Акты из Sheerly» (таблицы, права, отправка/сверка в тике, плательщик применяется триггером при зеркалировании)

- [ ] **Step 1:** Написать справку с точки зрения пользователя (без RPC и колонок).
- [ ] **Step 2:** Полный набор CI локально: `pnpm exec tsc --noEmit`, `pnpm lint`, `node --test --experimental-strip-types "src/lib/stock/**/*.test.mts" "src/lib/home/*.test.mts"`, скрипт-тесты `scripts/test-*.mjs` по списаниям; SQL-тесты 524/525 на `pnpm db:reset`.
- [ ] **Step 3:** Ревью ветки целиком (`superpowers:requesting-code-review`), исправить все замечания.
- [ ] **Step 4: Commit** и PR в `main`. Порядок выкатки в описании PR: миграции 524 → 525 на прод через SSH под `supabase_admin` **до** деплоя кода (код читает новые таблицы); затем ручной деплой в Coolify; владелец объявляет сотрудникам; через неделю без заявок в Telegram — выключить поток списаний в n8n, только по команде владельца.

---

## Дорожная карта

**Заход II — приготовление** (отдельный план после выкатки I): Task 0 для `warehouse.documents.cooking` (create → выход → `read` с `invoiceComponents` → remove); клиент `CookingInvoice`; в форме вид «Приготовление» (только полуфабрикаты и блюда с техкартой), кнопка «Рассчитать состав» пишет черновик и показывает состав с остатками, брошенный черновик удаляется при закрытии и шагом сверки через 2 ч; карточка ответственного показывает состав; выключение сценариев n8n приготовлений.

**Заход III — переработка**: Task 0 для `warehouse.documents.processing` (компоненты, результат `percentCostPriceSum:100`); таблица `stock_processing_templates` и настройки шаблонов (первый — «Табак: Сейф → Зал по категориям» с сопоставлением категории → позиция результата); форма «Переработка» за `stock.create_processing`, проведение сразу; отмена проведения ответственным; выключение «Переработки табака» в n8n в день выкатки и скрытие причины «Перемещение табака».
