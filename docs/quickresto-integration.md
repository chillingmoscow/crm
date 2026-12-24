# Интеграция с Quick Resto

Документ описывает, как наша система взаимодействует с Quick Resto: какие
слои API мы используем, какая у них аутентификация, какие хосты и какие
требования к учётке.

> **TL;DR**
>
> | Слой | Хост | Auth | Кого аутентифицирует | Для чего используется |
> |---|---|---|---|---|
> | **Public API** | `<layer>.quickresto.ru/platform/online/api` | `Authorization: Basic` (API login + API password) | API-юзер аккаунта (у нас — `nx815`) | Чтение справочников (`list`/`read`/`update`) — синхронизация QR → наша система. |
> | **Backoffice** | `<layer>.quickresto.ru/platform/data/...` | `Authorization: Bearer <access_token>` из Keycloak (OIDC) | Backoffice-пользователь, чья учётка использовалась в login (у нас — **`sheerly@bot.ru`**) | Запись и проведение документов: `items/update`, `document.v2/action` (provesti), и т.п. |

---

## Хосты

**`chilling.quickresto.ru` и `nx815.quickresto.ru` — один и тот же хост (алиасы).**
Quick Resto на каждый аккаунт выдаёт два DNS-имени:

- `<tenant>.quickresto.ru` — короткое «бренд» имя ресторана (у нас — `chilling`).
- `<layerName>.quickresto.ru` — техническое имя по `layerName` владельца аккаунта (у нас — `nx815`).

Оба резолвятся в один и тот же бэкенд, ходить можно по любому. В коде в качестве
канонического используется `<layerName>.quickresto.ru` (поле
`integration_connections.login` хранит `layerName`). В Make-сценариях
пользователь использует `chilling.quickresto.ru` — оба варианта эквивалентны.

В коде хост строится в [`src/lib/integrations/quickresto/client.ts`](../src/lib/integrations/quickresto/client.ts):

- `buildBaseUrl(layerName)` → `https://<layerName>.quickresto.ru/platform/online/api` (public API).
- `buildQuickRestoBackOfficeOrigin({ layerName })` → `https://<layerName>.quickresto.ru` (backoffice).

---

## Слой 1. Public API

**URL**: `https://<layerName>.quickresto.ru/platform/online/api/<path>?moduleName=…&className=…[&objectId=…]`

**Метод**: `GET` для `list`/`read`, `POST` для `update` (и для list, если есть body).

**Auth**: HTTP `Authorization: Basic base64(API_login:API_password)` — это
**API-пользователь аккаунта** (у нас в БД: `integration_connections.login`,
`integration_connections.password_*`). У нашего аккаунта это `nx815`.

Заголовки:

```
Authorization: Basic <…>
Connection: keep-alive
Content-Type: application/json
```

**Что умеет**: только то, что отдаёт публичный API — справочники
(ингредиенты, склады, должности, сотрудники, столы), документы инвентаризации,
обновление атрибутов документов. Это «read-mostly» слой.

**Что НЕ умеет**: бизнес-операции backoffice (создание позиций инвентаризации,
проведение актов, изменение остатков и т.п.). Они доступны только через
backoffice-слой (см. ниже).

**Helpers в коде**: `callQuickResto<T>(...)` в
[`src/lib/integrations/quickresto/client.ts`](../src/lib/integrations/quickresto/client.ts).
Все exported-функции, у которых в сигнатуре `login`+`password`, используют именно
этот слой: `listInventoryDocuments`, `readInventoryDocument`,
`updateInventoryDocument`, `listStores`, `listIngredientTreeItems`, `listEmployees`,
`listRoles` и т.д.

---

## Слой 2. Backoffice (Bearer-токен из Keycloak)

**URL**: `https://<host>.quickresto.ru/platform/data/<path>?<query>` (где host — любой из алиасов, см. выше).

**Метод**: `POST` (Spring REST data-grid).

**Auth — пошагово**:

1. **Вход в Keycloak (OIDC authorization-code, headless)** — `loginQuickRestoBackOffice`:
   1. `GET https://id.quickresto.ru/realms/QR/protocol/openid-connect/auth`
      query: `client_id=qrbo-frontend`, `redirect_uri=https://<layerName>.quickresto.ru/`,
      `response_type=code`, `scope=openid`, `response_mode=query`.
      Из HTML-страницы логина извлекается `loginAction` (URL-шага формы),
      cookies копятся между шагами (merge по имени, как в n8n).
   2. `POST <loginAction>` form: `identifier=<login>&identifierType=loginOrEmail` → новый `loginAction`.
   3. `POST <loginAction>` form: `password=<password>` → в `Location` приходит
      redirect с `?code=…`. Нет redirect ⇒ неверный логин/пароль.
   4. `POST https://id.quickresto.ru/realms/QR/protocol/openid-connect/token`
      form: `grant_type=authorization_code&code=…&redirect_uri=…&client_id=qrbo-frontend`
      → `access_token` + `expires_in`.
2. **Любой backoffice-вызов**: шлём `Authorization: Bearer <access_token>`.
   Токен аутентифицирует и идентифицирует backoffice-пользователя; дальше
   авторизация идёт по **роли** этого пользователя в QR.

> **У нас backoffice-юзер всегда `sheerly@bot.ru`** (поле
> `integration_connections.backoffice_login` + `backoffice_password_*`).
> Учётку владельца аккаунта QR мы НЕ кладём, чтобы интеграция работала через
> выделенного бот-пользователя.

**Хранение токена**: в `integration_connections.backoffice_cookie_{encrypted,iv,tag}`
(историческое имя колонок, миграция не нужна) лежит зашифрованный JSON
`{ authorization, expiresAt }`; `expiresAt` = now + `expires_in`. Перед
использованием `getBackOfficeAuth` проверяет срок жизни (skew 60с) и при
просрочке делает re-login. Токен без известного срока действия и legacy-строка
старой cookie тоже инвалидируются новым входом.

> **Ретраи при сетевой деградации.** Маршрут прода → `id.quickresto.ru`
> периодически деградирует (см. Граблики №6), поэтому все 4 шага KC-входа
> (и только они — data-вызовы не ретраятся, чтобы не повторять
> неидемпотентные POST/DELETE) ходят через `quickRestoFetch` c retry:
> 3 попытки с паузами 1с/3с на **pre-delivery** сетевые ошибки
> (`ENOTFOUND`, `ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`,
> `UND_ERR_CONNECT_TIMEOUT` и др.). HTTP-ответы (в т.ч. 5xx), TLS-ошибки и
> собственный 20с-таймаут не ретраятся.

**Важно про доступы**. Backoffice-слой авторизует по **должности (role)** этого
пользователя в QR. Если у `sheerly@bot.ru` не выдана нужная должность с
правами на конкретное действие — сервер отдаст `403 Forbidden` (на уровне
фильтра, **до бизнес-логики**). Это не баг кода — это конфиг QR. Должность
выдаётся в самом QR-backoffice (Настройки → Сотрудники / Должности).

### State-changing actions (provesti акт, create item, и т.п.)

`/platform/data/<module>/action` (`actionName: "process"` и аналоги) — тот же
Bearer:

```
Authorization: Bearer <access_token>
Connection: keep-alive
Content-Type: application/json; charset=utf-8
```

> ⚠️ Не добавлять `Accept`, `Origin`, `Referer` — используй прямой `fetch`
> (`processInventoryDocumentBackOffice`), не `callQuickRestoBackOfficeData`.

> **Исторически** (до перехода QR на Keycloak) Spring требовал здесь **одновременно**
> cookie-сессию и `Authorization: Basic` с API-creds (без cookie → 403, без Basic → 401).
> После OIDC-миграции идентичность даёт Bearer; Basic в тот же заголовок не
> помещается (HTTP-заголовок `Authorization` один), поэтому шлём только Bearer.
> Если `/action` отдаёт 401, повторяем вход; 403 означает недостаточные права
> роли back-office пользователя. Тело ответа не показываем из-за риска раскрыть
> данные сессии.

### Read-only backoffice endpoints

Для read-эндпоинтов (`items/select`, `items/update`) достаточно одного
`Authorization: Bearer`. Используется общий helper `callQuickRestoBackOfficeData`,
который добавляет `Origin`/`Referer` — для read-операций это нормально.

**Helpers в коде**:

- `loginQuickRestoBackOffice({ layerName, login, password })` — Keycloak-флоу
  (4 шага, см. выше); возвращает `{ authorization, expiresInSeconds }`.
- `getBackOfficeAuth({ connection, admin })` — берёт сохранённый токен из БД,
  если протух/отсутствует — логинится заново.
- `refreshBackOfficeAuth({ connection, admin })` — принудительный re-login.
- `callQuickRestoBackOfficeData<T>({ … authorization, path, query, body })` —
  общий helper для read backoffice-вызовов (добавляет Origin/Referer).
- `processInventoryDocumentBackOffice({ … authorization })` —
  прямой fetch с минимальными headers для state-changing `/action`.

### Семантика полей акта инвентаризации

Проверено на проде 2026-08-25/26 (акты СВ324, СВ338–СВ350).

Строка акта (`warehouse.inventory.items/select`):

| Поле QR | Смысл | Куда мапим |
| --- | --- | --- |
| `amountAtStore` (= `storeQuantity` = `storeQuantityKg`) | расчётный остаток | `calculated_amount` |
| `actualAmount` | факт, введённый при подсчёте | `actual_amount` |
| `amountTotal` | «общий фактический остаток» | — |
| `delta` | факт − расчётный | `difference_amount` |
| `differenceCost` | `delta × costPrice` | `difference_sum` |
| `costPrice` | себестоимость | `prime_cost` |

Отдельного `calculatedAmount` в payload **нет** — не искать.

**Расчётный остаток привязан к дате акта (`invoiceDate`), а не к моменту чтения.**
Продажи и поставки после даты акта его не двигают: акт СВ324 с пятидневным
разрывом между подсчётом и пересчётом показал 297 из 305 позиций без
расхождения. Меняется он только когда правят учёт за период **до** даты акта
(документы задним числом, пересчёт остатков) — так у СВ340 уехали 6 позиций на
16 212,50 ₽ уже после того, как мы прочитали акт. Практическое следствие: перед
проведением строки нужно перечитывать и сверять (`finalizeInventoryResults`).

Документ (`public API read`):

- позиции с расчётным остатком и разницей отдаёт **только** backoffice
  `items/select`. Массивы позиций public-payload (`effectedItems`,
  `prefabricatedItems`, `disassembledItems`) на живых актах приходили пустыми,
  но пустыми они бывают не всегда: `syncQuickRestoInventory` намеренно
  сваливается на них, когда backoffice недоступен, и сохраняет оттуда хотя бы
  id строк и `actualAmount`. Этот fallback рабочий — удалять его нельзя;
- `shortfallSum` / `surplusSum` заполняются **только после проведения**, до него нули;
- `className` в ответе — `…document.v2.InventoryDocument`, тогда как константа
  `INVENTORY_DOCUMENT_UPDATE_CLASS` в клиенте — `…document.InventoryDocument2`.
  При create/update это стоит проверять отдельно.
### Операции над актом инвентаризации (backoffice)

Проверено на проде 2026-08-26 (создан и удалён тестовый акт).

| Операция | Путь | Метод | Особенности |
| --- | --- | --- | --- |
| Создать акт | `warehouse.inventory.document.v2/create` | POST | акт создаётся **пустым**; `className` = `…document.v2.InventoryDocument`; public API `update` без `objectId` отвечает 400 `entityNotFound` |
| Номер нового акта | `warehouse.inventory.document.v2/preinit?className=…v2.InventoryDocument` | GET | отдаёт черновик карточки со следующим номером («СВ397»); номер не резервирует. `create` без `documentNumber` заводит акт с пустым номером — поэтому `createInventoryDocumentBackOffice` сначала берёт номер отсюда (проверено 2026-11-27) |
| Добавить позицию | `warehouse.inventory.items/create` | POST | телом — объект-образец (raw_payload другой строки) без полей конкретной строки: `id`, `hash`, `version`, `seqNumber`, `delta`, `amountAtStore`, `actualAmount`, `costPriceSum` и т.п. Расчётный остаток QR посчитает сам, уже на дату этого акта. Для позиции, которой ещё не было в актах, хватает `{className: …items.InventoryItem, product: {id, className, title}, measureUnit: {id, className}, actualAmount: 0}` — так собирает акт панель «Создать акт» (проверено 2026-11-27 на ингредиенте и блюде). **Темп:** без паузы (ответ ~30 мс) nginx QR после 20–25 запросов отвечает 429; с паузой 300 мс между запросами 265 позиций прошли без отказов (2026-11-27). Пауза задана в очереди клиента; 429 на create не повторяется вслепую — действие сверяет акт и продолжает |
| «Добавить группы» | `warehouse.inventory.items/action` `AddGroups` | POST | из API **не работает**: тело как у интерфейса (`data: {className: "AddSingleGroups", nomenclature: <узел warehouse.inventory.nomenclature.total>, movement}`, `owner`) отвечает 400 `{"type":"UnknownWebClientBehaviour"}` при любых вариантах (2026-11-27). Состав групп берём из своего каталога и кладём позиции по одной |
| Изменить факт | `warehouse.inventory.items/update` | POST | см. `updateInventoryItemBackOffice` |
| Удалить позицию | `warehouse.inventory.items/remove` | **DELETE с телом** | обязательны `ownerContextId`, `regTime`, `hash` строки. Без тела — `Object doesn't exist`, POST — 405, `/delete` — 404 |
| Удалить акт | `warehouse.inventory.document.v2/remove` | **DELETE с телом** | обязательны `regTime`, `contextModule=warehouse.inventory.items`. Удаление мягкое: прямое чтение по id отдаёт объект с `deleted:true`, повторный remove — 200. Тело — акт из back-office `read` (с `version`). Акт с позициями удаляется целиком |
| Сменить дату акта | `warehouse.inventory.document.v2/update` | POST | тело — акт из back-office `read`, а не из нашей копии. `timeZone` — смещение пояса заведения (`backOfficeTimeZoneParam` в `src/lib/inventory/act-date.ts`, Москва = −180): с `timeZone=0` из UTC-контейнера `invoiceDate` уезжает на −3 ч. Действие — `inventory/_actions/document-date.ts` |
| Провести акт | `warehouse.inventory.document.v2/action` | POST | `{actionName:"process", ids:[id], data:{…}}`, нужен Keycloak Bearer. С `timeZone=0` дата **в ответе** приходит сдвинутой на +3 ч, но хранимая `invoiceDate` не меняется — back-office `read` после проведения показывает исходную (проверено 2026-11-28, тестовые акты 10975 и 10977) |
| Отменить проведение | `warehouse.inventory.document.v2/action` | POST | `{actionName:"unprocess", …}` — то же тело, право `action_cancel` (у Sheerly Bot есть); Sheerly шлёт `timeZone` пояса заведения (−180), дата не меняется. Сразу после ответа акт `processed:false` и `processingState:"CANCELLING"`, через ~1 с — `UNPROCESSED`; удалять — только после этого. Остатки Quick Resto пересчитывает сам. Проверено 2026-11-27 на пустом тестовом акте (process → unprocess → remove) |

Ключевой нюанс: `remove` — это **DELETE с телом запроса**. Именно так делает
интерфейс QR; ни POST, ни DELETE без тела не работают. Хелперы —
`createInventoryDocumentBackOffice`, `createInventoryItemBackOffice`,
`removeInventoryItemBackOffice`, `removeInventoryDocumentBackOffice`.

### Операции над актом списания (backoffice)

Проверено 2026-12-19, тестовый акт АС2486 (id 11069): создан непроведённым, со
строкой «Соль Поваренная» 0,001 кг, переписан на сотрудника, удалён. Не
проводился. Проведение, отмена проведения и строка из объекта каталога проверены
2026-12-20 на втором тестовом акте АС2486 (id 11070, комментарий `Sheerly:test-post`,
причина «Прочее», склад «Основной»): создан нашим кодом (`discardInvoiceBody`,
`discardItemBody`, функции `client.ts`), проведён, распроведён и удалён. Класс акта — `ru.edgex.quickresto.modules.warehouse.documents.discard.DiscardInvoice`
(далее `…DiscardInvoice`), строки — `…documents.items.common.InvoiceItem`.
Общие query записи: `regTime=<now>`, `businessDayOffsetInMs=32400000`,
`timeZone=-180` (пояс заведения, `backOfficeTimeZoneParam`). Точные тела —
в `.superpowers/sdd/2026-12-19-stock-acts/task-0-qr-bodies.md`.

| Операция | Путь | Метод | Особенности (проверено 2026-12-19, тестовый акт АС2486) |
| --- | --- | --- | --- |
| Номер нового акта | `warehouse.documents.discard/preinit?className=…DiscardInvoice` | GET | отдаёт черновик со следующим номером «АС2486» (и `store` = «Основной», `processingState:"UNPROCESSED"`). Номер **не резервирует**: повторный вызов — тот же номер; после удаления акта номер снова свободен (preinit опять отдал АС2486). Проверка, что номер не занят, — public `list` с `filters:[{field:"documentNumber",operation:"eq",value:"АС…"}]` (этот фильтр работает) |
| Создать акт | `warehouse.documents.discard/create` | POST | query `mode=previous30Days` + общие. Тело: `className`, `documentNumber` и `title` (из preinit), `invoiceDate` (мс), `customerType:"SPECIAL"`, `customerName` = `description` причины, `discardReason` = объект причины из `core.dictionaries.orderdiscardreasons` (public `list`; «Прочее» = id 7, `withdrawFromStore:true`), `store:{id,title,className}`, `comment`, `processed:false`, `deleted:false`, `external:false`, `transactionRegTime`, `totalSum:0`, `hasInvoiceItems:false`, `permanent:false`. Ответ 200 — акт с `id`, `version:0`, `processingState:"UNPROCESSED"`. Склад и причина — на весь акт |
| Дата | — | — | с `timeZone=-180` `invoiceDate` сохраняется **ровно как прислана** (разница 0 мс в ответе create, back-office `read` и после `update`); n8n с `timeZone=0` прибавлял +3 ч вручную — так не делать |
| Кириллица | — | — | обычный `JSON.stringify` (UTF-8, `charset=UTF-8`) без `\uXXXX`: `comment` с «», «—», «Ё» прочитался back-office и public `read` байт в байт. Экранирование n8n не нужно |
| Добавить строку | `warehouse.documents.items.discard/create` | POST | query `ownerContextId=<id акта>`, `ownerContextClassName=…DiscardInvoice` + общие. Тело `{className:…InvoiceItem, product:<объект товара из public read>, measureUnit:product.measureUnit, actualAmount, effectiveAmount:0}`. Ответ сразу несёт `storeQuantity` (остаток на дату акта), `costPrice`, `id` строки. Строки — по одной, пауза 300+ мс (очередь клиента) |
| Прочитать акт | `warehouse.documents.discard/read?id=&className=…DiscardInvoice` | GET | шапка целиком: `version`, `processed`, `processingState`, `deleted`, `customerType`, `operator`, `discardReason`, `comment`, `invoiceDate` (мс), `itemList` (строка с названиями), `totalSum`. **Строк нет** (поля `invoiceItems` нет), `hasInvoiceItems` остаётся `false` и после добавления строки, `version` от добавления строки не растёт |
| Строки акта | `warehouse.documents.items.discard/select?ownerContextId=&ownerContextClassName=…DiscardInvoice&start=0&count=…` | GET | ответ `{ds:[…], utilityData}`; строка: `id`, `product`, `productName`, `actualAmount`, `storeQuantity`, `costPrice`, `measureUnitName`, `version`. Суммы строки в public `read`: `costPriceSum` — себестоимость, из неё складывается `totalSum` акта; `fixedTotalSum` с итогом расходится (АС2419: 81,07 против 64,23 ₽, проверено 21.12.2026). Public `read` акта тоже отдаёт `invoiceItems[]` со `storeQuantity` и `invoiceDate` в ISO (UTC) |
| Найти акт по маркеру в `comment` | `warehouse.documents.discard/select?mode=previous30Days&start=&count=150&sortField[]=invoiceDate&sortOrder[]=desc` | GET | фильтра по `comment` на сервере **нет**: public `list` игнорирует `filters` по `comment` (`like`, `contains`, `eq` — отдаёт все ~4 200 актов), back-office `select` игнорирует `search`/`filter`. Ищем перебором окна 30 дней (страницы по 150) и сравнением `comment` у себя — тестовый акт нашёлся. Для дат старше 30 дней — public `list` с фильтром `invoiceDate` (`range`): отдаёт и `comment`, и `store`, 11 актов за неделю октября — 0,1 с; у приготовления (`cooking.CookingInvoice`) так же (проверено 21.12.2026). Удалённые акты в `select` и public `list` не попадают |
| Сменить корреспондента на сотрудника | `warehouse.documents.discard/update` | POST | тело — акт из back-office `read` с `customerType:"EMPLOYEE"`, `operator:{id,className:…personnel.employee.Employee}` (хватает id и класса — Quick Resto сам развернул сотрудника), `customerName` = `shortName` сотрудника, `discardReason:null`, плюс `original_entity_sent` (копия прочитанного акта), как у `items/update`. Ответ 200, `version` 0→1; `read` и public `read` показали `EMPLOYEE` и `operator` 45 (Sheerly Bot), дата и строки не тронуты. Так же выглядят акты «на сотрудника», сделанные в интерфейсе (`discardReason` пуст, `customerName` — короткое имя) |
| Удалить акт | `warehouse.documents.discard/remove` | **DELETE с телом** | query `mode=previous30Days`, `contextModule=warehouse.documents.items.discard` + общие; тело — акт целиком из back-office `read` (с `version`). Ответ 200 — акт с `deleted:true`. Удаление мягкое: back-office `read` по id отдаёт `deleted:true`, `processed:false`; **public `read` по id удалённый акт по-прежнему отдаёт, и поля `deleted` в нём нет** — признак удаления брать из back-office `read` или из отсутствия в `select`/`list`. Акт со строкой удаляется целиком |
| Товар строки из каталога Sheerly | — | — | проверено 2026-12-20, тестовый акт АС2486 (id 11070): `ingredients.raw_payload` «Соль Поваренная» (SingleProduct 2798) с `measureUnit` только `{id, className}`, дополненный `withMeasureUnit` (`send.ts`) до `{id:2, className, name:"кг"}` (`fullName`/`code` в каталоге пустые), Quick Resto принял как есть: строка создана, `storeQuantity` 4,987, `costPrice` 12,99, `totalSum` акта 0,01299. Читать товар из back-office ради строки не нужно |
| Провести акт | `warehouse.documents.discard/action` | POST | проверено 2026-12-20, тестовый акт АС2486 (id 11070): `processDiscardInvoiceBackOffice` (общий `runDocumentAction`, как у инвентаризации) — query `businessDayOffsetInMs=32400000&timeZone=-180`, тело `{actionName:"process", ids:[id], data:{start:0,count:150,mode:"previous30Days",sortField:["invoiceDate"],sortOrder:["desc"],timeZone}}`. Ответ 200 — **массив** актов (проведённый акт целиком, `version` 0→1). Первый же `read` через ~0,4 с: `processed:true`, `processingState:"PROCESSED"`, `version:2` (промежуточного состояния не видно). `storeQuantity` строки после проведения не меняется (4,987 до и после) — это остаток на дату акта, а не текущий. `version` растёт — `update`/`remove` после проведения только по свежему `read` |
| Отменить проведение | `warehouse.documents.discard/action` | POST | проверено 2026-12-20, тестовый акт АС2486 (id 11070): `unprocessDiscardInvoiceBackOffice`, то же тело с `actionName:"unprocess"`. Ответ 200 — массив актов (`version:3`). Как у инвентаризации: первый `read` — `processed:false`, `processingState:"CANCELLING"` (`version:4`), через ~1 с — `UNPROCESSED`. После этого акт удалился обычным `remove` (`deleted:true`, `version:5`); строка при отмене не тронута |

### Операции над актом приготовления (backoffice)

Проверено 2026-12-20, тестовый акт ПР799 (id 11072, комментарий `Sheerly:test-cooking`):
создан, получил строку «Сахарный сироп Simple (900 мл)» (SemiProduct 1231) 0,01 л,
проведён, распроведён и удалён. Класс акта —
`ru.edgex.quickresto.modules.warehouse.documents.cooking.CookingInvoice` (далее
`…CookingInvoice`), строки выхода — `…documents.items.cooking.CookingItem`, строки
расхода — `…documents.items.cooking.components.CookingItemComponent`. Общие query записи
те же, что у списания: `regTime=<now>`, `businessDayOffsetInMs=32400000`, `timeZone=-180`.
Тела строит `src/lib/stock/acts/qr-body.ts`.

| Операция | Путь | Метод | Особенности (проверено 2026-12-20, тестовый акт ПР799) |
| --- | --- | --- | --- |
| Номер нового акта | `warehouse.documents.cooking/preinit?className=…CookingInvoice` | GET | **есть**, как у списания: черновик с `documentNumber:"ПР799"`, `fromStore` и `store` = «Основной» (с вложенным юрлицом — его в тело create не переносить), `processingState:"UNPROCESSED"`. Номер не резервирует: после удаления акта preinit снова отдал ПР799 |
| Создать акт | `warehouse.documents.cooking/create` | POST | query `mode=previous30Days` + общие. Тело: `className`, `documentNumber` и `title` (из preinit), `invoiceDate` (мс), `fromStore` (склад, откуда списываются исходные продукты) и `store` (куда приходит выход) — оба `{id,title,className:…store.Store}`, `comment`, `processed:false`, `deleted:false`, `external:false`, `transactionRegTime`, `totalSum:0`, `hasInvoiceItems:false`, `permanent:false`. Причины и корреспондента у приготовления нет. Ответ 200 — акт с `id`, `version:0`. `invoiceDate` с `timeZone=-180` сохранился ровно как прислан. `authorWeb` в ответе — сотрудник Quick Resto id 1, а не Sheerly Bot |
| Добавить выход | `warehouse.documents.items.cooking/create` | POST | query `ownerContextId=<id акта>`, `ownerContextClassName=…CookingInvoice` + общие. Тело `{className:…CookingItem, product, measureUnit:product.measureUnit, actualAmount}` — **без** `effectiveAmount`. Объект товара из `ingredients.raw_payload` (полуфабрикат), дополненный как в `withMeasureUnit` (`measureUnit` `{id:3, className, name:"л"}`), принят как есть. Ответ — строка с `id`; в строке выхода `storeQuantity`/`toStoreQuantity` — остаток выхода на складе-получателе на дату акта (0,65651 л), `toStoreQuantityKg` = × `ratio`, `costPrice` — себестоимость 1 ед. выхода по техкарте (55,72 ₽/л) |
| Прочитать акт | `warehouse.documents.cooking/read?id=&className=…CookingInvoice` | GET | шапка: `version`, `processed`, `processingState`, `deleted`, `comment`, `invoiceDate`, `totalSum` (= себестоимость расхода, 0,55734 после добавления выхода). Строк и `invoiceComponents` в back-office `read` **нет** |
| Строки выхода | `warehouse.documents.items.cooking/select?ownerContextId=&ownerContextClassName=…CookingInvoice&start=0&count=150` | GET | `{ds:[{object}]}`; строка: `id`, `product`, `actualAmount`, `measureUnit`, `storeQuantity`, `toStoreQuantity(Kg)`, `costPrice`, `costPriceSum`, `ratio`, `effectivePack`, `emptyRouteCard` |
| Расход по техкарте | `warehouse.documents.items.cooking.components/select?ownerContextId=&ownerContextClassName=…CookingInvoice&start=0&count=1000` | GET | появляется сразу после добавления выхода, считает Quick Resto. Строка: `product` (`{id,className,title}`), `actualAmount` (в единицах компонента, округлено до 5 знаков: 0,00778 кг сахара), `measureUnit` (`{id,title}`), `storeQuantity` — остаток компонента на складе-отправителе на дату акта, `costPrice`, `costPriceSum`; `id` у строк **0** — это расчёт, не хранимые строки, править их нельзя. **Не листается:** `start` игнорируется, на любую «страницу» приходит весь расход заново (проверено на проде 22.12.2026, ПР799) — читать одним запросом с большим `count`; постраничное чтение до пустой страницы уходило в потолок и складывало расход ×100. Режимы `mode=routeCardMode` (по умолчанию, техкарта без разложения) и `mode=recursiveMode` (до конечных ингредиентов): на этом акте совпали — в техкарте сиропа нет вложенных полуфабрикатов. Одинаковые компоненты разных выходов суммируются в одну строку (акт ПР790). Public `read` акта отдаёт то же: `invoiceItems[]` (выход) и `invoiceComponents[]` (расход) |
| Найти акт по маркеру | `warehouse.documents.cooking/select?mode=previous30Days&start=&count=150&sortField[]=invoiceDate&sortOrder[]=desc` | GET | в строках есть `comment` — перебор с поиском метки работает, как у списания (за 30 дней на проде 12 актов). Удалённый акт в `select` не попадает |
| Провести | `warehouse.documents.cooking/action` | POST | тело как у списания (`runDocumentAction`): `{actionName:"process", ids:[id], data:{start:0,count:150,mode:"previous30Days",sortField:["invoiceDate"],sortOrder:["desc"],timeZone:-180}}`, query `businessDayOffsetInMs=32400000&timeZone=-180`. Ответ 200 — массив актов (`version:1`); первый `read` через ~0,4 с — `processed:true`, `PROCESSED`, `version:2`. `storeQuantity` выхода и компонентов после проведения не меняются — это остаток на дату акта |
| Отменить проведение | `warehouse.documents.cooking/action` | POST | то же тело с `actionName:"unprocess"`. Ответ 200 (`version:3`); первый же `read` — уже `processed:false`, `UNPROCESSED`, `version:4` (состояния `CANCELLING` не застали). Строки и расход не тронуты |
| Удалить акт | `warehouse.documents.cooking/remove` | **DELETE с телом** | query `mode=previous30Days`, `contextModule=warehouse.documents.items.cooking` + общие; тело — шапка из свежего back-office `read`. Ответ 200 — `deleted:true`; back-office `read` — `deleted:true`, `version:5`. Public `read` удалённый акт отдаёт по-прежнему и без поля `deleted` — как у списания |

### Операции над актом переработки (backoffice)

Проверено 2026-12-21, тестовый акт АП1168 (id 11082, комментарий `Sheerly:test-processing`):
1 г «Стандарт / Sebero / Vanilla» (SingleProduct 2376) со склада 16 «Кальяны / Сейф» в
«Табак / Стандарт» (417) на складе 2 «Кальяны / Зал» — создан, проведён, распроведён, удалён.
Класс акта — `ru.edgex.quickresto.modules.warehouse.documents.processing.ProcessingInvoice`
(далее `…ProcessingInvoice`), что ушло — `…documents.items.processing.components.ProcessingComponent`,
что получилось — `…documents.items.processing.ProcessingInvoiceItem`. Общие query записи — те же,
что у списания. Тела строит `src/lib/stock/acts/qr-body.ts`.

| Операция | Путь | Метод | Особенности (проверено 2026-12-21, тестовый акт АП1168) |
| --- | --- | --- | --- |
| Номер нового акта | `warehouse.documents.processing/preinit?className=…ProcessingInvoice` | GET | «АП1168», не резервирует: после удаления акта отдал тот же номер |
| Создать акт | `warehouse.documents.processing/create` | POST | тело как у приготовления, плюс `extraExpenses:0`; `fromStore` — откуда, `store` — куда. С `timeZone=-180` дата сохранилась ровно как прислана (n8n слал `timeZone=0`, и его акты стоят на 3 часа раньше) |
| Добавить строку | `warehouse.documents.items.processing.components/create` | POST | **и для того, что ушло, и для результата** — отличается только `className`. Тело `{className, product, measureUnit, actualAmount, effectiveAmount}` (оба количества одинаковые), у результата ещё `percentCostPriceSum:100`. Ответ несёт `storeQuantity`: у компонента — остаток на складе «откуда», у результата — на складе «куда» |
| Прочитать акт | `warehouse.documents.processing/read?id=&className=…` | GET | шапка; строк нет. `totalSum` — себестоимость компонентов |
| Строки | `warehouse.documents.items.processing.components/select` (ушло) и `warehouse.documents.items.processing/select` (получилось) с `ownerContextId` / `ownerContextClassName` | GET | у каждой строки `product`, `actualAmount`, `storeQuantity` |
| Найти по метке | `warehouse.documents.processing/select?mode=previous30Days…`; для старых дат — публичный `list` | GET | оба отдают `comment`, `fromStore`, `store`; удалённых актов в них нет |
| Провести / отменить | `warehouse.documents.processing/action` | POST | как у приготовления: первый `read` сразу `PROCESSED` / `UNPROCESSED`. Остатки обоих складов двигаются и возвращаются сразу |
| Удалить акт | `warehouse.documents.processing/remove` | **DELETE с телом** | `contextModule=warehouse.documents.items.processing`, тело — свежий `read` |

### Операции над приходной накладной (backoffice)

Проверено 2026-12-23, тестовая накладная «ПРОБА-SHEERLY»: создана непроведённой с двумя
строками, отмечена оплаченной, отметка снята, удалена. Проверено 2026-12-24, вторая накладная от имени
приложения: создана, проведена, проведение отменено, удалена; остаток склада вернулся, суммы и НДС
сошлись до копейки. Третья накладная 2026-12-24: проведена, отмечена оплаченной, отметка снята, проведение
отменено, удалена (см. «Отметка оплаты» ниже). Класс — `ru.edgex.quickresto.modules.warehouse.documents.incoming.IncomingInvoice`
(далее `…IncomingInvoice`), строки — `…documents.items.common.InvoiceItem`. Общие query записи — те же,
что у списания.

| Операция | Путь | Метод | Особенности |
| --- | --- | --- | --- |
| Следующий номер | `warehouse.documents.incoming/preinit?className=…IncomingInvoice` | GET | «ПН…»; поставщика и склад подставляет сам, их не переносить |
| Создать | `warehouse.documents.incoming/create` | POST | query `mode=previous30Days` + общие. Тело: `className`, `documentNumber` и `title` (свой номер принят как есть), `invoiceDate` (мс), `provider:{id,className}` (хватает id и класса), `store:{id,title,className}`, `comment`, `extraExpenses:0`, `paid:false`, `processed:false`, `deleted:false`, `external:false`, `transactionRegTime`, `totalSum:0`, `hasInvoiceItems:false`, `permanent:false`. Дата с `timeZone=-180` сохранилась ровно как прислана |
| Добавить строку | `warehouse.documents.items.incoming/create` | POST | query `ownerContextId`, `ownerContextClassName=…IncomingInvoice` + общие. Тело: `product`, `measureUnit`, `actualAmount`, `effectiveAmount:0`, `vat` (объект ставки с `className`), цена и суммы — см. ниже |
| Прочитать | `…incoming/read` и `warehouse.documents.items.incoming/select` | GET | шапка без строк; строки — `{ds:[{object}]}` |
| Найти по метке | `…incoming/select?mode=previous30Days…`, публичный `list` | GET | `comment` отдают оба; фильтр `list` по `documentNumber` работает; удалённой накладной нет ни там, ни там |
| Отметить оплату | `…incoming/update` | POST | тело — свежий `read` + `paid:true`, `paymentDate` (мс), `transactionAccount:{id,className:…finances.tranaccounts.TranAccount}`, `original_entity_sent`. Снять — `paid:false`, `paymentDate:null`, `transactionAccount:null`. Работает и на непроведённой, и на проведённой: дата сохраняется точно, строки, суммы и остатки склада не тронуты |
| Удалить | `…incoming/remove` | **DELETE с телом** | `mode=previous30Days`, `contextModule=warehouse.documents.items.incoming`, тело — свежий `read`; удаление мягкое |

**Деньги строки.** Присланный `fixedTotalSum` сохраняется: при цене 33,33 × 3 = 99,99 и присланных
100,00 осталось 100,00, и итог шапки сложился из него. Без `fixedTotalSum` сумма = `priceWithVat` ×
количество. **`price` (цена без НДС) Quick Resto сам не выводит:** без неё он считает её нулём, и вся
сумма уходит в НДС (`fixedVatSum` 99,99 из 100). Значит, присылать надо и `price`, и
`fixedTotalSumWithoutVat`, и `fixedVatSum`; с ними суммы сохраняются как присланы (24.12.2026). Ответ `create` несёт
недосчитанные суммы (нули) — сверять только по повторному чтению. `costPriceSum` строки — от
себестоимости товара, а не от цены накладной.

**Отметка оплаты из Sheerly** (`updateIncomingPaymentBackOffice`, `src/lib/stock/acts/supply-payment.ts`):
намерение пишем у себя до запроса, исход берём только из повторного `read`. Запись без ответа не повторяем:
накладная показывает «Проверяем», исход выясняет карточка или общий тик через две минуты. Счета —
публичный `list` модуля `finances.tranaccounts` (`…finances.tranaccounts.TranAccount`), название в `name`,
зеркало — `stock_payment_accounts`.

**Баланс счёта.** Отметка у проведённой накладной сразу уменьшает `balance` счёта на её сумму (без
округления строк: 22,346 вместо 22,35). Снятие отметки, отмена проведения и удаление его **не
возвращают** (проверено 2026-12-24, через минуту баланс прежний). На непроведённой баланс не менялся.
Тело снятия у нас то же, что у самого Quick Resto: его `view.js` (`clearPaymentInfo`) перед сохранением
тоже обнуляет `paymentDate` и `transactionAccount`; снятие в его интерфейсе мы не пробовали. В
`finances.transactions` оплата накладной не видна: там только ручные корректировки.

**Справочники** (публичный `list` и back-office `select`): `core.dictionaries.vat` (`…vat.Vat`) — 0, 5, 10,
20 и 22 %, все `priceIncludesVat`; отдельной записи «Без НДС» нет, это 0 % (`id` 1).
`finances.tranaccounts` (`…TranAccount`) — счета оплаты, название в `name`. `warehouse.providers` —
поставщики трёх классов (`Organization`, `Businessman`, `NaturalPerson`), название в `shortName`;
публичный `list` по `Organization` отдаёт все три. Класс поставщика нужен для создания накладной.

**Остатки склада одним запросом** — `warehouse.store.products/select?ownerContextId=<id склада>&ownerContextClassName=…store.Store&start=0&count=1000`
(GET, 331 позиция сейфа за 0,8 с). Строка: `productId`, `productQuantityMU` — остаток в единице
позиции (`measureUnitName`), `dtype`. **Листать нельзя**: `start` раздел не учитывает и на `start=1000`
отдаёт тот же полный список (проверено 21.12.2026), поэтому запрос один. Позиции с нулевой историей на складе в ответ не попадают.

### Техкарта: где взять состав

Проверено 2026-12-20 (чтение; тестовый акт ПР799 и 12 настоящих актов приготовления за
30 дней — ПР787–ПР798).

- **В карточке товара состава нет.** Ни back-office, ни public `read`
  `warehouse.nomenclature.semiproduct` / `…dish` не отдают компонентов; поле `recipe` —
  текст рецепта (у большинства пустой). В `ingredients.raw_payload` (полуфабрикаты и
  блюда) техкарты тоже нет: там те же поля public `list`. Из карточки полезны только
  `pack` и `ratio`.
- **Состав — модуль `warehouse.nomenclature.routecard`** (вкладка «Тех. карта» карточки;
  нашли по `/platform/views/warehouse.nomenclature.semiproduct/view.json`):
  `GET warehouse.nomenclature.routecard/select?ownerContextId=<id товара>&ownerContextClassName=<класс товара>&start=0&count=150`
  (Bearer, как остальные чтения). Строка `…routecard.RouteCard`: `cardProduct` — компонент
  целиком (с `measureUnit`, `className`), `cardProductQty` — количество брутто **в единицах
  компонента** (кг, л, шт), `grossWeightKg` = `cardProductQty × cardProductEffectiveRatio`
  (у компонента в шт — вес, бывает 0), `netWeight`/`finalWeight` после потерь `coldLoss`/`hotLoss`
  (%), `productPrimeCost`, `storeQuantity` (текущий остаток компонента, кг),
  `storeProductVersion` — версия техкарты, из неё **`pack` = выход** в единицах
  приготовляемого товара. `utilityData.aggregates` — суммы брутто/нетто/себестоимости.
  Без `ownerContextVersion` отдаётся текущая версия; список версий —
  `warehouse.nomenclature.version/select` с тем же owner-контекстом (`currentVersion`,
  `effectiveDate`, `pack`). Работает и для блюд (`ownerContextClassName=…dish.Dish`).
  `warehouse.nomenclature.routecard.version/select` с `ownerContextId` товара **не
  годится**: id там понимается как id версии и отдаёт чужие техкарты;
  `routecard_report/select` — «где используется», не состав.
- **«Метод списания» (`routeWithdrawType`)** у блюда, полуфабриката и модификатора решает, что
  снимет со склада и продажа, и акт списания: `BYONESELF` — сам товар, `BYROUTING` — продукты по
  техкарте, `FIRST_ONESELF_THEN_BYROUTING` — сначала готовые, остальное по техкарте, `BYNULL` — не
  списывать. Поле есть только в back-office карточке
  (`warehouse.nomenclature.{dish,semiproduct,mods}/read?id=&className=`), публичный `list` его не
  отдаёт, а в `cardProduct` строки техкарты оно ненастоящее (у всех `BYROUTING`). Проверено
  21.12.2026: акт АС2488, блюдо «Сироп / Сахар» с третьим методом и остатком 0 списало 0,01 л
  сиропа, остаток блюда остался 0. `BYNULL` проверен вживую
  21.12.2026: акт списания провёлся, со склада ничего не ушло. Расчёт —
  `src/lib/stock/acts/withdraw.ts`.
- **`storeQuantity` в `routecard/select` — в килограммах**, а не в единицах компонента: делить на
  `cardProductEffectiveRatio` (0,50986 кг сиропа = 0,56651 л).
- **Что спишется за N единиц выхода:** `cardProductQty × N / storeProductVersion.pack`
  по каждой строке, одинаковые компоненты разных выходов — сложить; Quick Resto округляет
  до 5 знаков. Сверено: тестовый акт (0,01 л сиропа → сахар 0,7 × 0,01 / 0,9 = 0,00778 кг,
  вода 0,00667 л) и все 52 строки расхода 12 настоящих актов, в том числе с `pack` ≠ `ratio`
  (Негрони 10 пц при выходе 11, суперджус 1 л при выходе 1,5 л) — совпали все.
- **Грабли единиц.** `ratio`/`effectiveRatio` товара — пересчёт его единицы в «кг» для
  весовых полей (`…Kg`), в расчёт расхода не входит. `pack` брать из
  `storeProductVersion`, а не из вложенного в строку `storeProduct`: там `pack` и
  `effectivePack` бывают 1 при выходе 0,9. Техкарта берётся на текущую версию; Quick Resto
  в акте считает по версии на дату акта — у актов «задним числом» после смены версии
  расчёт может разойтись. Пустой расход у выхода = у товара нет техкарты — так в n8n
  владельца, у нас не проверялось (в строке выхода и в карточке товара есть признак
  `emptyRouteCard`).

### Auth-retry

Access_token живёт недолго (обычно минуты). Если токен протух или отозван:

- 401 или редирект на вход → `isBackOfficeAuthError` детектит, wrapper
  обновляет токен и повторяет вызов один раз.
- 403 → прав у back-office пользователя недостаточно; повторный вход не поможет.
- Плюс proactive-refresh: `getBackOfficeAuth` перелогинивается за 60 секунд
  до `expiresAt`, не дожидаясь 401.

Wrappers `listBackOfficeInventoryItemsWithSession` и
`processBackOfficeInventoryDocumentWithSession` реализуют этот auth-retry
вокруг основного вызова.

---

## Файлы в коде

| Файл | Назначение |
|---|---|
| [`src/lib/integrations/quickresto/client.ts`](../src/lib/integrations/quickresto/client.ts) | Все низкоуровневые QR-вызовы (public API + backoffice). |
| [`src/app/(dashboard)/inventory/actions-shared.ts`](../src/app/(dashboard)/inventory/actions-shared.ts) | Хелперы для backoffice с auth-retry (`getBackOfficeAuth`, `refreshBackOfficeAuth`, `*WithSession`-обёртки). |
| [`src/app/(dashboard)/inventory/_actions/`](../src/app/(dashboard)/inventory/_actions/) | Server actions актов по доменам: `sync`, `create`, `documents`, `document-date`, `results`, `recount`, `draft` и др. |
| [`src/lib/inventory/quickresto-sync.ts`](../src/lib/inventory/quickresto-sync.ts), [`nomenclature-sync.ts`](../src/lib/inventory/nomenclature-sync.ts) | Синк номенклатуры, складов и открытых актов (раз в 3 часа и кнопкой «Синхронизировать»). |
| [`src/app/(dashboard)/settings/integrations/quickresto/page.tsx`](../src/app/(dashboard)/settings/integrations/quickresto/page.tsx) | UI настройки интеграции (creds). |
| [`src/app/(onboarding)/onboarding/actions.ts`](../src/app/(onboarding)/onboarding/actions.ts) | Онбординг — первичная настройка интеграции. |

### Карта вызовов и авторизации CRM

| Сценарий | API | Авторизация |
| --- | --- | --- |
| Проверка подключения, импорт заведений, должностей и сотрудников | `/platform/online/api` | API-логин и пароль, Basic |
| Синхронизация номенклатуры, складов и актов; чтение акта перед отправкой и после проведения | `/platform/online/api` | API-логин и пароль, Basic |
| Чтение и изменение строк акта, создание акта (панель «Создать акт» и акт пересчёта), смена даты, перенос позиций и проведение | `/platform/data` | Выделенный back-office пользователь, Keycloak Bearer |

### Другие пользователи API

| Модуль | Что читает или пишет | Код |
| --- | --- | --- |
| Продажи (смены, статистика, допродажи) | `report.datasources.sales`, кассовые смены и движения | `src/lib/sales/quickresto.ts`, `sync.ts`, `statistics-sync.ts`, `additional-sync.ts` |
| Зарплата | `personnel.salary.workshift`, `front.encashment`, `report.datasources.sales` | `src/lib/payroll/source.ts` |
| Бонусные операции зарплаты | `crm.accounting.account` (`accountDebit` / `accountCredit`) | `src/lib/payroll/bonus-worker.ts`, `bonus-executor.ts` |
| Кандидаты и сотрудники: заведение, увольнение, восстановление | `personnel.employee`, `warehouse.store.employee`, `crm.customer`, `crm.customer.contacts`, `crm.accounting.account` | `src/lib/candidates/provision.ts`, `src/lib/people/termination-remote.ts`, `restore-remote.ts`, `src/lib/payroll/casual-quickresto.ts` |
| Списания | `warehouse.documents.discard` | `src/lib/stock/writeoff-sync.ts` |
| «Резервы»: «Занят по кассе» | `front.openorders` (list, раз в ~30 с; `table.id` = `venue_tables.quickresto_table_id`; `id` заказа у других API другой — заказ узнаём по столу и `openTime`; ответу дольше 10 с или пустому после 3 с не верим — прод 01.12.2026 однажды ответил ~15 с пустым списком при открытых заказах) | `src/lib/sales/quickresto.ts` (`readOpenOrders`), `src/lib/hall/open-orders.ts`, `open-orders-sync.ts` |
| Фото блюд | `warehouse.nomenclature.dish` | `src/lib/integrations/quickresto/dish-photo.ts`, `src/lib/inventory/dish-photo-sync.ts` |

Переход n8n с cookie-сессии на Keycloak не доказывает отключение отдельного
Basic-доступа `/platform/online/api`. Перед его заменой требуется контрольный
запрос к действующему подключению. Без ответа API CRM сохраняет существующую
схему публичного доступа.

---

## Граблики (распространённые)

1. **403 на `/action` при валидном токене** — у backoffice-пользователя
   (`sheerly@bot.ru`) **не выдана должность с нужными правами** в QR. Лечится
   только в QR-админке (выдать роль), не кодом. **Подтверждено и закрыто
   2026-06-02**: blueprint Make ходил под владельцем аккаунта,
   у которого право есть; после выдачи боту
   системной роли на проведение инвентаризации `/action` стал отдавать 200.
2. **401 на `/action`** — токен протух/невалиден → автоматический re-login
   и retry (см. Auth-retry). Если рефреш не помогает — смотри тело ответа.
3. **`redirect_uri` в token exchange** должен точно совпадать со значением,
   зарегистрированным в Keycloak: код шлёт `https://<layerName>.quickresto.ru/`
   (из `buildQuickRestoBackOfficeOrigin`). Ошибка `invalid_redirect_uri` /
   `redirect_uri_mismatch` на шаге 4 флоу = нужно сверить с QR.
4. **Разные user-пулы API vs backoffice**: креды API-пользователя
   (`nx815:<API_pwd>`) **НЕ совпадают** с креды backoffice-пользователя
   (`sheerly@bot.ru:<bot_pwd>`). Это два разных пользователя в QR. Mixing
   неаккуратно — частая ошибка (мы её несколько раз делали).
5. **Не добавлять лишних заголовков на `/action`** (Accept/Origin/Referer) —
   пользоваться прямым `fetch`, не `callQuickRestoBackOfficeData`.
6. **Сетевая деградация прода → `id.quickresto.ru` (77.95.133.244)** —
   маршрут с прода (Timeweb, СПб) к Keycloak-хосту периодически теряет
   40–60% пакетов, TCP-коннект то подвисает, то проходит за 15мс
   (симптомы: `fetch failed` / `UND_ERR_CONNECT_TIMEOUT` в мастере,
   «не удалось соединиться с id.quickresto.ru»). Это деградация маршрута,
   а не баг кода; лечится ретраями KC-входа (`quickRestoFetch`, 3 попытки)
   и/или временем (окна бывают минутами). Диагностика с прода:
   `mtr -r -c 10 id.quickresto.ru`, `curl -sv --max-time 5 https://id.quickresto.ru/`.
   Альтернативных хостов Keycloak на стороне QR нет
   (`keycloak/sso/auth.quickresto.ru` → `.254` — другой сервис).
7. **Номер приходной накладной — не ключ.** В истории поставок один номер
   встречался 141 раз у разных документов. Связь — только по ID документа
   Quick Resto; поставщика сопоставлять по ID контрагента, а не по названию.
8. **Склад одного аккаунта — только в одном источнике.** Пересечение складов
   между разными подключениями или заведениями одного аккаунта запрещено:
   иначе одни и те же движения считаются дважды.
9. **Запись в бэк-офис — с поясом заведения.** Любой `update`/`action`,
   который несёт дату, шлёт `timeZone` пояса заведения, а тело берёт из
   свежего back-office `read`, не из нашей копии.
10. **Исторические грабли больше не актуальны** (оставлены для контекста):
   CookieTheft/remember-me (Spring cookie-сессии), 401 при Basic-only на
   `/action` — всё это из до-Keycloak эпохи.

---

## Источники

- Этот документ.
- n8n-воркфлоу пользователя «QR / Login Keycloak [sub]» — эталон нового
  headless-входа в Keycloak (auth page → identifier → password → token exchange).
- Память: `quickresto_backoffice_auth.md` — кейсы 401/403 и CookieTheft
  до-Keycloak эпохи (исторический контекст).
- Make-сценарии пользователя — исторический pattern login+action (PR #471 → #475).
