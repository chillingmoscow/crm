# Акт приготовления в Quick Resto — рабочие тела запросов

Временная справка для плана «Приготовление». Проверено на проде 2026-12-20, тестовый
акт ПР799 (id 11072, комментарий `Sheerly:test-cooking`): создан → выход 0,01 л
«Сахарный сироп Simple (900 мл)» → проведён → распроведён → удалён. Сводка и грабли —
`docs/quickresto-integration.md`, разделы «Операции над актом приготовления» и
«Техкарта: где взять состав».

Все вызовы — back-office `https://<layer>.quickresto.ru/platform/data/...` с
`Authorization: Bearer <access_token>` (Sheerly Bot). Чтения и записи — через
`callQuickRestoBackOfficeData` (GET без тела, POST с телом), удаление —
`callQuickRestoBackOfficeRemove` (DELETE с телом), действия — как `runDocumentAction`
(прямой fetch без `Accept`/`Origin`/`Referer`).

```ts
const COOK_MODULE = "warehouse.documents.cooking";
const COOK_CLASS = "ru.edgex.quickresto.modules.warehouse.documents.cooking.CookingInvoice";
const COOK_ITEMS_MODULE = "warehouse.documents.items.cooking";
const COOK_ITEM_CLASS = "ru.edgex.quickresto.modules.warehouse.documents.items.cooking.CookingItem";
const COOK_COMPONENTS_MODULE = "warehouse.documents.items.cooking.components";
// строки расхода: "ru.edgex.quickresto.modules.warehouse.documents.items.cooking.components.CookingItemComponent"
const ROUTECARD_MODULE = "warehouse.nomenclature.routecard";
const STORE_CLASS = "ru.edgex.quickresto.modules.warehouse.store.Store";

// общие query записи (как discardWriteQuery)
const writeQuery = { regTime: Date.now(), businessDayOffsetInMs: 32400000, timeZone: -180 };
```

## 0. Состав техкарты без документа

```
GET warehouse.nomenclature.routecard/select
  ?ownerContextId=1231
  &ownerContextClassName=ru.edgex.quickresto.modules.warehouse.nomenclature.semiproduct.SemiProduct
  &start=0&count=150&businessDayOffsetInMs=32400000&timeZone=-180
```

Ответ (сокращено до нужных полей):

```json
{
  "ds": [
    { "object": {
      "className": "ru.edgex.quickresto.modules.warehouse.nomenclature.routecard.RouteCard",
      "id": 983, "seqNumber": 1,
      "cardProduct": { "className": "…singleproduct.SingleProduct", "id": 90, "title": "Сахар / Песок",
                       "measureUnit": { "id": 2, "name": "кг", "…": "…" } },
      "cardProductQty": 0.7, "cardProductEffectiveRatio": 1, "cardProductEffectiveAmount": 0.7,
      "grossWeightKg": 0.7, "coldLoss": 57, "hotLoss": 0, "netWeight": 0.301, "finalWeight": 0.301,
      "productPrimeCost": 71.63698, "storeQuantity": 2.79975, "measureUnitShortName": "кг",
      "storeProduct": { "id": 1231, "pack": 1, "effectivePack": 1, "ratio": 0.9, "…": "…" },
      "storeProductVersion": { "id": 452, "name": "Версия 1", "pack": 0.9, "effectivePack": 0.9,
                               "currentVersion": false, "effectiveDate": 1687884866634 }
    } },
    { "object": { "cardProduct": { "id": 2638, "title": "Вода из фильтра", "measureUnit": { "id": 3, "name": "л" } },
                  "cardProductQty": 0.6, "storeProductVersion": { "pack": 0.9 }, "…": "…" } }
  ],
  "utilityData": {
    "settings": { "locked": false, "routeCardCalculationMethod": "CONSTANT_LOSS_METHOD" },
    "aggregates": { "grossWeightKg": 1.3, "netWeight": 0.901, "finalWeight": 0.901, "cardProductPrimeCost": 50.145886, "_count": 2 }
  }
}
```

Расход за N единиц выхода: `cardProductQty × N / storeProductVersion.pack`
(не `storeProduct.pack` — там 1). За 0,01 л: сахар 0,7 × 0,01 / 0,9 = 0,00778 кг,
вода 0,6 × 0,01 / 0,9 = 0,00667 л — ровно как посчитал Quick Resto в акте; на 12 настоящих
актах совпали все 52 строки.

## 1. Номер

```
GET warehouse.documents.cooking/preinit?className=ru.edgex.quickresto.modules.warehouse.documents.cooking.CookingInvoice
```

Ответ: черновик с `"documentNumber": "ПР799"`, `"title": "ПР799"`, `fromStore` и `store`
(«Основной», id 1, с вложенным `liteBusiness` — реквизиты юрлица, в create не переносить),
`processingState: "UNPROCESSED"`, `invoiceDate` = сейчас. Номер не резервирует.

## 2. Создать акт

```
POST warehouse.documents.cooking/create?mode=previous30Days&regTime=<now>&businessDayOffsetInMs=32400000&timeZone=-180
```

```json
{
  "className": "ru.edgex.quickresto.modules.warehouse.documents.cooking.CookingInvoice",
  "documentNumber": "ПР799",
  "title": "ПР799",
  "invoiceDate": 1797771210186,
  "fromStore": { "id": 1, "title": "Основной", "className": "ru.edgex.quickresto.modules.warehouse.store.Store" },
  "store": { "id": 1, "title": "Основной", "className": "ru.edgex.quickresto.modules.warehouse.store.Store" },
  "comment": "Sheerly:test-cooking",
  "processed": false,
  "deleted": false,
  "external": false,
  "transactionRegTime": 1797771210186,
  "totalSum": 0,
  "hasInvoiceItems": false,
  "permanent": false
}
```

Ответ 200: акт целиком, `"id": 11072`, `"version": 0`, `"invoiceDate": 1797771210186`
(как прислан), `processingState: "UNPROCESSED"`, `authorWeb` — сотрудник id 1.

## 3. Добавить выход

```
POST warehouse.documents.items.cooking/create
  ?ownerContextId=11072
  &ownerContextClassName=ru.edgex.quickresto.modules.warehouse.documents.cooking.CookingInvoice
  &regTime=<now>&businessDayOffsetInMs=32400000&timeZone=-180
```

```json
{
  "className": "ru.edgex.quickresto.modules.warehouse.documents.items.cooking.CookingItem",
  "product": "<ingredients.raw_payload полуфабриката 1231 целиком, measureUnit дополнен как withMeasureUnit>",
  "measureUnit": { "id": 3, "className": "ru.edgex.quickresto.modules.core.dictionaries.measureunits.MeasureUnit", "name": "л" },
  "actualAmount": 0.01
}
```

`product` — объект из каталога (24 поля public `list`: `id`, `className`, `name`, `pack`,
`ratio`, `measureUnit` и т.д.), `measureUnit` в нём — тот же объект, что и рядом.
Ответ 200: `{"className":"…CookingItem","id":70803,"version":0,"seqNumber":1,"product":{…полная карточка…},…}`.

## 4. Прочитать

```
GET warehouse.documents.cooking/read?id=11072&className=…CookingInvoice
GET warehouse.documents.items.cooking/select?ownerContextId=11072&ownerContextClassName=…CookingInvoice&start=0&count=150&businessDayOffsetInMs=32400000&timeZone=-180
GET warehouse.documents.items.cooking.components/select?ownerContextId=11072&ownerContextClassName=…CookingInvoice&start=0&count=150&businessDayOffsetInMs=32400000&timeZone=-180
    (необязательно &mode=routeCardMode | recursiveMode)
```

Шапка после добавления выхода: `version: 0`, `totalSum: 0.55734`, без строк.

Строка выхода (из `items.cooking/select`):

```json
{ "id": 70803, "product": { "id": 1231, "…": "…" }, "actualAmount": 0.01, "measureUnit": { "id": 3 },
  "storeQuantity": 0.65651, "toStoreQuantity": 0.65651, "toStoreQuantityKg": 0.59086,
  "costPrice": 55.71765, "costPriceSum": 0.55718, "ratio": 0.9, "effectivePack": 1, "emptyRouteCard": false }
```

Строка расхода (из `items.cooking.components/select`):

```json
{ "object": {
  "className": "ru.edgex.quickresto.modules.warehouse.documents.items.cooking.components.CookingItemComponent",
  "id": 0, "seqNumber": 1,
  "product": { "className": "…singleproduct.SingleProduct", "id": 90, "title": "Сахар / Песок", "deleted": false },
  "productName": "Сахар / Песок", "productDtype": "SingleProduct",
  "actualAmount": 0.00778, "effectiveAmount": 0.00778,
  "measureUnit": { "className": "…MeasureUnit", "id": 2, "title": "кг", "deleted": false }, "measureUnitName": "кг",
  "storeQuantity": 2.79975, "storeQuantityKg": 2.79975,
  "costPrice": 71.63698, "costPriceSum": 0.55734, "ratio": 1, "effectivePack": 1, "emptyRouteCard": false,
  "toStore": { "id": 1, "title": "Основной", "className": "…store.Store" },
  "date": 1797771210186
}, "type": "item" }
```

Вторая строка: вода 2638, `actualAmount: 0.00667`, л, `costPrice: 0`.
`utilityData.aggregates.costPriceSum: 0.55734`.

Public API `read` (`moduleName=warehouse.documents.cooking`, `className=…CookingInvoice`,
`objectId=11072`) отдаёт те же данные одним ответом: `invoiceItems[]` (выход) и
`invoiceComponents[]` (расход), `invoiceDate` в ISO (UTC).

## 5. Провести / отменить проведение

```
POST warehouse.documents.cooking/action?businessDayOffsetInMs=32400000&timeZone=-180
Authorization: Bearer …
Connection: keep-alive
Content-Type: application/json; charset=utf-8
```

```json
{ "actionName": "process", "ids": [11072],
  "data": { "start": 0, "count": 150, "mode": "previous30Days", "sortField": ["invoiceDate"], "sortOrder": ["desc"], "timeZone": -180 } }
```

Ответ 200 — массив из одного акта (`version: 1`); `read` через ~0,4 с — `processed: true`,
`processingState: "PROCESSED"`, `version: 2`. Отмена — то же тело с
`"actionName": "unprocess"`: ответ `version: 3`, первый `read` — `processed: false`,
`UNPROCESSED`, `version: 4`.

## 6. Удалить

```
DELETE warehouse.documents.cooking/remove
  ?mode=previous30Days&contextModule=warehouse.documents.items.cooking
  &regTime=<now>&businessDayOffsetInMs=32400000&timeZone=-180
```

Тело — шапка из свежего back-office `read` (с `version: 4`). Ответ 200 `deleted: true`;
back-office `read` — `deleted: true`, `version: 5`. В `select` акт больше не попадает,
preinit снова отдаёт ПР799.
