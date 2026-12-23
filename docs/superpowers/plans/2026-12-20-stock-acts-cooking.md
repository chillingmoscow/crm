# Акты в Sheerly — заход II: приготовление — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Сотрудник оформляет акт приготовления (что получилось и сколько) с телефона или станции, видит состав по техкарте до отправки, акт уходит в Quick Resto черновиком «ПР…», ответственный проводит его из той же очереди «Ждут проведения».

**Architecture:** Тот же акт `stock_acts` с `kind = 'cooking'` и тот же путь, что у списания (заход I): сохранение → черновик в Quick Resto → проведение ответственным → фоновая досылка и сверка. Отличия — модуль Quick Resto (`warehouse.documents.cooking`), строки — выход (`role = 'in'`), без причины и плательщика. Состав до отправки — из техкарты Quick Resto (`warehouse.nomenclature.routecard/select`) по формуле, проверенной на проде; в карточке ответственного — расход из черновика (`warehouse.documents.items.cooking.components/select`).

**Tech Stack:** Next.js 15, Supabase (RPC, RLS), `node:test`, SQL-тесты `supabase/tests/`.

**Spec:** `docs/superpowers/specs/2026-12-19-stock-acts-design.md` (раздел «Приготовление»); проверенные на проде тела — `docs/superpowers/plans/cooking-qr-bodies.md` и `docs/quickresto-integration.md` («Операции над актом приготовления», «Техкарта: где взять состав»). Заход I — `docs/superpowers/plans/2026-12-19-stock-acts.md`.

**Отличие от спеки (решение по итогам проверки 20.12.2026):** состав считается **до** отправки из техкарты, без черновика в Quick Resto; кнопки «Рассчитать состав», брошенных черновиков и их уборки нет.

## Global Constraints

- Всё из Global Constraints захода I (русские тексты и `raise exception`, `actionResult`, `set search_path`, композитные FK, проверка GRANT/REVOKE в миграции, `deploySafe`/`useDeployDraft`, ключ запроса на форму, `fetchAllRows`/`chunk`, `mediaUrl`, выдуманные данные в «Что нового»).
- Номер миграции — следующий свободный по `origin/main` (сейчас последняя 528 → **529**; была 528, перенумерована при мерже: 528 занял `payroll_adesk_unique_link`). Миграция пересоздаёт `public.stock_act_save` — тело брать из **526** этой ветки целиком (правило CLAUDE.md о `create or replace`).
- Право — существующее `stock.create_acts` («Оформлять списания и приготовления»); новых прав нет.
- Quick Resto: `timeZone` = пояс заведения (−180), запись не повторяется вслепую, создание — через `withAccountCreateLock`, маркер `Sheerly:<id>` в `comment`, номер — `warehouse.documents.cooking/preinit` («ПР…», не резервирует).
- Расход по техкарте: `Σ cardProductQty × N / storeProductVersion.pack` по одинаковым `cardProduct.id`, округление до 5 знаков; `pack` — из `storeProductVersion`, не из `storeProduct`; `ratio` в расход не входит.
- Только полуфабрикаты и блюда (`kind in ('semi_finished','dish')`); у блюда — как в списании (`sellingType='WHOLE'`, порция).
- Плательщика у приготовления нет: поле «Кто платит» не показывается, `stock_act_set_payer`/`mark_posting` с плательщиком для `cooking` отказывают (уже так в 526).
- PR этого захода открывается в `main` только после мержа PR #916 (захода I); до того — коммиты в ветке `claude/stock-acts-cooking`.

## Review Focus

1. **Позиция без техкарты** — отправить нельзя, текст «У позиции нет техкарты в Quick Resto»; если проверить нельзя (Quick Resto недоступен) — отправка разрешена с пометкой, но провести такой акт нельзя, пока в черновике пусто. Тест: `postStockAct` для `cooking` с пустым расходом → `ok:false` (Task 3); форма блокирует при `noTechCard` (Task 5).
2. **Дробный выход и единицы** (0,35 л сиропа при техкарте на 0,9 л) — расход совпадает с Quick Resto до 5 знаков. Тест: `cookingComponents` на данных ПР799 (сахар 0,00778, вода 0,00667 для 0,01 л) (Task 2).
3. **Повтор / обрыв при отправке** — один «ПР» в Quick Resto: тот же путь поиска по маркеру, что у списания. Тест: `sendStockAct` для `cooking` с таймаутом после create → второй вызов не создаёт (Task 3).
4. **Нехватка ингредиентов** — проведение не блокируется, ответственный видит «было → станет» по каждому компоненту. Тест: shortages из расхода черновика (Task 3).
5. **Права и вид** — сотрудник не может сменить вид у существующего акта, у приготовления нет причины/«по моей вине»/плательщика. SQL-тест (Task 1).

---

## Task 1: База — приготовление принимается (миграция 529)

**Files:**
- Create: `supabase/migrations/529_stock_acts_cooking.sql`
- Modify: `supabase/tests/stock_acts_rpc.sql`

**Interfaces — Produces:**
- `public.stock_act_save` — тело из 526 без блока `if p_kind = 'cooking' then raise exception 'Приготовление появится позже'`. Остальные проверки приготовления в функции уже есть (только `semi_finished`/`dish`, без причины, без «по моей вине»); строка пишется с `role = 'in'`, склад — `private.stock_act_store` по группе позиции. Фото у приготовления необязательно.
- Миграция проверяет, что `stock_act_save` пересоздана с `search_path` и что EXECUTE у `authenticated` сохранился (`has_function_privilege`).

- [ ] **Step 1: Failing SQL test** в `stock_acts_rpc.sql`: (а) `stock_act_save(kind='cooking')` с полуфабрикатом и количеством 0,35 → акт создан, строка `role='in'`, `reason_external_id is null`; (б) с ингредиентом → «Приготовить можно только полуфабрикат или блюдо: «…»»; (в) с `reasonExternalId` → «У приготовления нет причины списания»; (г) правка акта списания с `p_kind='cooking'` → «Вид акта менять нельзя»; (д) `stock_act_mark_posting` с плательщиком для `cooking` → «Плательщик выбирается только у списания». Убрать прежний тест «Приготовление появится позже» (FAIL 28).
- [ ] **Step 2:** `pnpm db:reset` + тест → FAIL на (а).
- [ ] **Step 3:** Написать 529.
- [ ] **Step 4:** `pnpm db:reset` + `stock_acts_schema.sql`, `stock_acts_rpc.sql` → PASS.
- [ ] **Step 5: Commit** `Акты: приготовление принимается базой (529)`

## Task 2: Quick Resto — акт приготовления и техкарта

**Files:**
- Modify: `src/lib/integrations/quickresto/client.ts`
- Create: `src/lib/stock/acts/cooking.ts`, `src/lib/stock/acts/cooking.test.mts`
- Modify: `src/lib/stock/acts/qr-body.ts`, `src/lib/stock/acts/qr-body.test.mts`

**Interfaces — Produces:**
- Клиент (тела и пути — из `cooking-qr-bodies.md`; общий код со списанием выносить, не копировать): `preinitCookingNumberBackOffice`, `createCookingInvoiceBackOffice`, `createCookingItemBackOffice` (→ `{ id, storeQuantity, costPrice }`), `readCookingInvoiceBackOffice` (шапка с достоверным `deleted` + строки выхода + `components` из `items.cooking.components/select`), `findCookingByMarkerBackOffice` (как у списания, бросает на потолке страниц), `processCookingInvoiceBackOffice` / `unprocessCookingInvoiceBackOffice` (`runDocumentAction("warehouse.documents.cooking", …)`), `removeCookingInvoiceBackOffice` (`contextModule=warehouse.documents.items.cooking`), `listRouteCardBackOffice(input & { productClassName: string; productId: number }): Promise<RouteCardRow[]>` (`warehouse.nomenclature.routecard/select`, `scanPages`).
- `type RouteCardRow = { componentId: number; componentClassName: string; name: string; unitName: string | null; qty: number; pack: number; storeQuantity: number | null; component: unknown }`.
- `cookingComponents(rows: RouteCardRow[], output: number): Array<{ componentId: number; name: string; unitName: string | null; quantity: number; storeQuantity: number | null }>` — формула из Global Constraints; пустой `rows` → `[]`; `pack <= 0` у любой строки → бросить «Техкарта в Quick Resto заполнена неверно».
- `cookingInvoiceBody(input: { number: string; invoiceDate: number; storeExternalId: number; storeTitle: string; actId: string; comment: string | null }): object` (`fromStore` и `store` — один склад), `cookingItemBody(product: unknown, quantity: number): object` (без `effectiveAmount`).

- [ ] **Step 1: Failing tests** `cooking.test.mts`: данные ПР799 — сироп, выход 0,01: сахар `cardProductQty 0.7`, вода `0.6`, `pack 0.9` → `[{сахар 0.00778}, {вода 0.00667}]`; два ряда с одним `componentId` суммируются; пустой ввод → `[]`; `pack 0` → бросает. `qr-body.test.mts`: `cookingInvoiceBody` — `className …CookingInvoice`, `fromStore.id === store.id`, `processed:false`, `comment` начинается с `Sheerly:`; `cookingItemBody` — `className …CookingItem`, нет `effectiveAmount`.
- [ ] **Step 2:** `node --test --experimental-strip-types "src/lib/stock/acts/*.test.mts"` → FAIL.
- [ ] **Step 3:** Реализовать.
- [ ] **Step 4:** тесты → PASS; `tsc`, `lint` → чисто.
- [ ] **Step 5: Commit** `Quick Resto: акт приготовления и техкарта`

## Task 3: Отправка, проведение и сверка для приготовления

**Files:**
- Modify: `src/lib/stock/acts/ports.ts`, `send.ts`, `post.ts`, `reconcile.ts`, `runtime.ts`, `fakes.mts`, `send.test.mts`, `post.test.mts`, `reconcile.test.mts`

**Interfaces:**
- Consumes: Task 2.
- Produces:
  - `SendDeps.port: QrPort` заменяется на `SendDeps.portFor(kind: "writeoff" | "cooking"): QrPort`; у порта приготовления `updateCustomer`/`restoreSpecial` бросают «Только для списания». `createStockActsQrPort(input & { kind })`, `createStockActDeps` собирает оба порта. Все вызовы и тесты переводятся механически.
  - `QrDoc` получает необязательное `components?: Array<{ componentId: number; name: string; quantity: number; storeQuantity: number | null }>` (заполняет порт приготовления).
  - `send.ts`: группа приготовления — по складу (`reasonExternalId = null`, как у `planQrDocuments` сейчас); тела — `cookingInvoiceBody`/`cookingItemBody`; убрать `throw "Приготовление пока не отправляется"`.
  - `post.ts`: для `cooking` — без `updateCustomer`/`restoreSpecial`; перед `process` у каждого документа `read` → если `components` пусты → `ok:false`, «У позиции нет техкарты в Quick Resto — проверьте техкарту и проведите ещё раз», `process` не вызывается; `shortages` — по компонентам (`storeQuantity < quantity`).
  - `runtime.ts`: выборки сверки и шага по `kind in ('writeoff','cooking')`.

- [ ] **Step 1: Failing tests:** `send.test.mts` — приготовление создаёт один «ПР» на склад, строка через `cookingItemBody`; таймаут после create → повтор находит по маркеру, второго create нет. `post.test.mts` — приготовление с пустыми компонентами → `ok:false` и ни одного `process`; с компонентами → `process`, `shortages` по компоненту «сахар» (`before 0.005`, `after -0.00278`); `updateCustomer` не вызывается. `reconcile.test.mts` — проведённое прямо в Quick Resto приготовление переводится в `posted`.
- [ ] **Step 2:** прогон → FAIL.
- [ ] **Step 3:** Реализовать.
- [ ] **Step 4:** все `src/lib/stock/acts/*.test.mts` → PASS; `tsc` → чисто.
- [ ] **Step 5: Commit** `Акты: отправка и проведение приготовления`

## Task 4: Действия сервера — вид «Приготовление» и состав

**Files:**
- Modify: `src/app/(dashboard)/documents/writeoffs/acts-actions.ts`
- Modify: `src/lib/stock/acts/product-search.ts`, `product-search.test.mts`

**Interfaces — Produces:**
- `saveSchema.kind: z.enum(["writeoff","cooking"])`; у `cooking` `reasonExternalId` должен быть `null`, `myFault` — `false` (иначе русская ошибка до базы).
- `loadActProducts(venueId, query, mode: "writeoff" | "cooking" = "writeoff")` — для `cooking` только `semi_finished`/`dish` (`isCookingProduct(row)` в `product-search.ts`, блюдо — по тем же правилам, что `isActProduct`).
- `previewCooking(venueId: string, lines: Array<{ productId: string; quantity: number }>): Promise<{ kind: "ready"; lines: Array<{ productId: string; noTechCard: boolean; components: Array<{ name: string; unitName: string | null; quantity: number; storeQuantity: number | null }> }> } | { kind: "unavailable"; reason: string }>` — `stock.create_acts` или `stock.post_acts`; товар из `ingredients` (`raw_payload` → `className`, `external_id`), `listRouteCardBackOffice` + `cookingComponents`; не больше 50 строк; без Quick Resto — `unavailable` с `qrErrorText`.
- `loadStockActStock(actId)` для `cooking` — `kind:"ready"` с `components` по документам (`before = storeQuantity`, `after = before − quantity`, сумма по компоненту и складу), тип ответа расширить `components?: Array<{ name; unitName; before; after }>`.

- [ ] **Step 1: Failing test** `product-search.test.mts`: `isCookingProduct` — ингредиент → false, полуфабрикат → true, порционное блюдо → true, весовое блюдо → false.
- [ ] **Step 2:** прогон → FAIL; реализовать; → PASS.
- [ ] **Step 3:** Действия; `tsc`, `lint` → чисто.
- [ ] **Step 4: Commit** `Акты: действия для приготовления и расчёт состава`

## Task 5: Форма — вид «Приготовление»

**Files:**
- Modify: `src/components/shared/stock-acts/act-sheet.tsx`, `act-line-editor.tsx`, `product-picker.tsx`, `my-acts.tsx`
- Modify: `src/lib/stock/acts/form.ts`, `form.test.mts`

**Interfaces:** Consumes Task 4. `ActForm` получает `kind: "writeoff" | "cooking"` (черновик старого вида без `kind` читается как `writeoff` — `readFormDraft`).

- Переключатель вверху формы «Списание · Приготовление» (сегментированный контрол из DS), смена вида очищает позиции после `ConfirmDialog`, если они есть; у существующего акта вид не меняется.
- Строка приготовления: позиция (поиск `mode:"cooking"`), количество с единицей и подсказкой, фото по желанию; причины и «по моей вине» нет.
- Под строкой — «Спишется по техкарте:» список компонентов с количеством и единицей; при нехватке остатка — жёлтая пометка у компонента; расчёт `previewCooking` через 600 мс после последнего изменения позиции/количества, пока считается — «Считаем состав…».
- `submitBlocker` для `cooking`: нет позиции/количества → как сейчас; `noTechCard` у строки → «У позиции нет техкарты в Quick Resto»; `unavailable` → не блокирует, надпись «Состав не загрузился — Quick Resto посчитает его сам; проведёт ответственный после проверки».
- Тексты после отправки: «Готово, приготовление ждёт проведения».

- [ ] **Step 1: Failing tests** `form.test.mts`: `lineIssue` для `cooking` не требует причины; `submitBlocker(cooking, preview с noTechCard)` → «У позиции нет техкарты в Quick Resto»; `readFormDraft` старого черновика без `kind` → `kind:"writeoff"`; `toSaveLines` для `cooking` — `reasonExternalId:null`, `myFault:false`.
- [ ] **Step 2:** прогон → FAIL; реализовать `form.ts`; → PASS.
- [ ] **Step 3:** Вёрстка по `docs/design-system.md` и `docs/mobile-web.md`.
- [ ] **Step 4:** Проверка в браузере (dev-сервер через Bash в фоне, `TZ=UTC`, `http://<имя>.localhost:<порт>`, телефон 375×812): переключение вида, приготовление из двух позиций, без Quick Resto — надпись «Состав не загрузился», акт сохраняется и виден в «Моих актах» как «Приготовление»; станция — тот же сценарий. Снимки — в scratchpad, сервер остановить.
- [ ] **Step 5:** `tsc`, `lint` → чисто. **Commit** `Акты: форма приготовления`

## Task 6: Очередь ответственного — приготовление

**Files:**
- Modify: `src/app/(dashboard)/documents/writeoffs/_components/act-card.tsx`, `acts-queue.tsx`

- В очереди у приготовления — значок вида «Приготовление», позиции «что получилось».
- Карточка: блок «Спишется по техкарте» из `loadStockActStock` (`components`: «на складе X → станет Y», жёлтое при нехватке); «Кто платит» не показывается; «Провести» с ошибкой «нет техкарты» показывает её текст в подвале.
- [ ] **Step 1:** Вёрстка; проверка в браузере на тестовом акте приготовления (локально Quick Resto нет — «Остаток не загрузился», «Провести» → понятная ошибка).
- [ ] **Step 2:** `tsc`, `lint` → чисто. **Commit** `Акты: приготовление в очереди проведения`

## Task 7: Справка, «Что нового», CLAUDE.md, финальная проверка

**Files:**
- Modify: `docs/handbook/documents/stock-acts.md` (раздел «Приготовление»), `writeoffs-help.tsx`
- Create: `src/content/station-news/2026-12-2x-cooking.ts` + строка в `index.ts`, медиа `public/station-news/<id>/` (WebP 1280×800 ≤ 200 КБ, выдуманные позиции)
- Modify: `CLAUDE.md` (абзац «Акты из Sheerly»: приготовление, техкарта через `routecard`, расход по формуле, проверка пустого расхода перед проведением)
- Delete: `docs/superpowers/plans/cooking-qr-bodies.md` (содержимое уже в `docs/quickresto-integration.md`)

- [ ] **Step 1:** Тексты для пользователя, без технических слов.
- [ ] **Step 2:** Полный набор CI локально + `pnpm db:reset` и SQL-тесты актов.
- [ ] **Step 3: Commit** `Акты: справка и «Что нового» для приготовления`
- [ ] **Step 4:** Выкатка (в описании PR): миграция 529 через SSH до деплоя; после выкатки — объявить сотрудникам; через неделю без заявок в Telegram — выключить сценарии приготовлений n8n (`C9kVr7TnNyESQQec`, `pZF4uLUIsJdj0cMr`, `xF1M2sZhh6YZrqUL`) по команде владельца.
