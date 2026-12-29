// Подделки Quick Resto и базы для тестов отправки и проведения актов (не тест сам по себе).

import { findMarker } from "./qr-body.ts";

const PRODUCT_CLASS = "ru.edgex.quickresto.modules.warehouse.nomenclature.singleproduct.SingleProduct";

export const TIMEOUT = () => new Error("Quick Resto request timed out after 20s");

/** Аккаунт и заведение акта из `makeAct` — к ним привязаны зависимости тестов. */
export const SCOPE = { accountId: "acc", venueId: "ven" };

/** Акт в памяти в том виде, в каком его отдаёт `ActsStore.loadAct`. */
export function makeAct(over = {}) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    accountId: "acc",
    venueId: "ven",
    kind: "writeoff",
    status: "saved",
    revision: 1,
    qrSyncedRevision: null,
    comment: null,
    occurredAt: Date.UTC(2026, 11, 19, 20, 0, 0),
    createdAt: Date.UTC(2026, 11, 19, 20, 0, 0),
    updatedAt: Date.UTC(2026, 11, 19, 20, 0, 0),
    payerPool: null,
    payerKey: null,
    lastError: null,
    lines: [line({ id: "l1", product: 2798, quantity: 0.5, reason: 7 })],
    docs: [],
    reasons: new Map([
      [7, { title: "Прочее", raw: { id: 7, description: "Прочее", className: "Reason" } }],
      [8, { title: "Бой посуды", raw: { id: 8, description: "Бой посуды", className: "Reason" } }],
    ]),
    stores: new Map([[1, "Основной"], [2, "Кальяны / Зал"]]),
    ...over,
  };
}

export function line({ id, product, quantity, reason = 7, store = 1, name = `Товар ${product}`, payload, kind = "ingredient" }) {
  return {
    id,
    position: 1,
    productId: `p-${product}`,
    productName: name,
    productExternalId: product,
    productKind: kind,
    productPayload:
      payload === undefined
        ? { id: product, className: PRODUCT_CLASS, name, measureUnit: { id: 2 } }
        : payload,
    measureUnit: { id: 2, name: "кг", fullName: "Килограмм", code: "166" },
    quantity,
    reasonExternalId: reason,
    storeExternalId: store,
  };
}

/** Акт приготовления: полуфабрикат на складе 1, без причины. */
export function makeCookingAct(over = {}) {
  return makeAct({
    kind: "cooking",
    lines: [line({ id: "l1", product: 1231, quantity: 0.01, reason: null, kind: "semi_finished", name: "Сахарный сироп" })],
    ...over,
  });
}

/** Акт переработки: два табака «Стандарта» и один «Премиума» со склада 16 на склад 2. */
export function makeProcessingAct(over = {}) {
  const row = (id, product, quantity, groupKey, role = "out") => ({
    ...line({ id, product, quantity, reason: null, store: role === "in" ? 2 : 16, name: `${groupKey} ${product}` }),
    groupKey,
    role,
  });
  return makeAct({
    kind: "processing",
    autoPost: true,
    lines: [
      row("o1", 2376, 0.2, "Стандарт"),
      row("o2", 2841, 0.08, "Премиум"),
      row("o3", 2248, 0.4, "Стандарт"),
      row("i1", 417, 0.6, "Стандарт", "in"),
      row("i2", 420, 0.08, "Премиум", "in"),
    ],
    stores: new Map([[16, "Кальяны / Сейф"], [2, "Кальяны / Зал"]]),
    ...over,
  });
}

/** Накладная: две позиции на складе 1, номер из бумаги, поставщик 501. */
export function makeSupplyAct(over = {}) {
  const row = (id, product, quantity, amountCents, vatRate) => ({
    ...line({ id, product, quantity, reason: null }),
    role: "in",
    amountCents,
    vatRate,
  });
  return makeAct({
    kind: "supply",
    lines: [row("l1", 2798, 3, 100000, 22), row("l2", 2799, 0.5, 25050, 0)],
    supply: {
      supplierExternalId: "501",
      supplierName: "ООО «Пример»",
      supplierClass: "Organization",
      number: "УТ-17",
      vatIds: new Map([[0, 1], [22, 6]]),
    },
    sendHold: false,
    ...over,
  });
}

/**
 * `SendDeps.portFor`, который отдаёт `port` только для ожидаемого вида акта: тест
 * заодно проверяет, что акт идёт в Quick Resto через порт своего вида.
 */
export function portFor(port, kind = "writeoff") {
  return (asked) => {
    if (asked !== kind) throw new Error(`Порт «${asked}» не ожидался (ждали «${kind}»)`);
    return port;
  };
}

/** База: акт в памяти и упрощённая `stock_act_record_send`. */
export function fakeStore(act, employees = new Map()) {
  const calls = [];
  let rowId = 0;
  const store = {
    act,
    calls,
    async loadAct(id) {
      return id === act.id ? structuredClone(act) : null;
    },
    async recordSend({ actId, docs, status, error, revision, hold }) {
      calls.push({ op: "recordSend", status, error, revision, docs: structuredClone(docs) });
      if (store.failRecordOnce) {
        store.failRecordOnce = false;
        throw new Error("Supabase недоступен");
      }
      if (actId !== act.id) throw new Error("Акт не найден");
      if (revision > act.revision) throw new Error("Проверьте ревизию отправленного акта");
      for (const d of docs) {
        let row = d.qrExternalId != null ? act.docs.find((r) => r.qrExternalId === d.qrExternalId) : undefined;
        if (!row) {
          row = act.docs.find(
            (r) =>
              !r.deleted &&
              (r.groupKey ?? null) === (d.groupKey ?? null) &&
              r.storeExternalId === d.storeExternalId &&
              r.reasonExternalId === d.reasonExternalId &&
              (d.qrExternalId == null || r.qrExternalId == null),
          );
        }
        if (!row) {
          act.docs.push({
            id: `doc-${++rowId}`,
            storeExternalId: d.storeExternalId,
            reasonExternalId: d.reasonExternalId,
            qrExternalId: d.qrExternalId ?? null,
            qrNumber: d.qrNumber ?? null,
            ...(d.groupKey ? { groupKey: d.groupKey } : {}),
            processed: d.processed ?? false,
            deleted: d.deleted ?? false,
          });
        } else {
          row.qrExternalId = d.qrExternalId ?? row.qrExternalId;
          row.qrNumber = d.qrNumber ?? row.qrNumber;
          row.processed = d.processed ?? row.processed;
          row.deleted = d.deleted ?? row.deleted;
        }
      }
      const late = status !== "pending" && revision <= (act.qrSyncedRevision ?? 0);
      if (["saved", "send_failed", "send_unknown", "pending"].includes(act.status) && !late) {
        act.status = status;
        act.lastError = status === "pending" ? null : error;
      }
      if (act.kind === "supply") act.sendHold = hold === true;
      if (status === "pending") act.qrSyncedRevision = Math.max(act.qrSyncedRevision ?? 0, revision);
    },
    async markDocProcessed(docId) {
      calls.push({ op: "markDocProcessed", docId });
      act.docs.find((d) => d.id === docId).processed = true;
    },
    async markDocUnprocessed(docId) {
      calls.push({ op: "markDocUnprocessed", docId });
      act.docs.find((d) => d.id === docId).processed = false;
    },
    async stopAutoPost() {
      calls.push({ op: "stopAutoPost" });
      act.autoPost = false;
    },
    async setLastError(actId, status, error) {
      calls.push({ op: "setLastError", status, error });
      if (act.status === status) act.lastError = error;
    },
    async loadEmployee(accountId, employeeId) {
      return employees.get(employeeId) ?? null;
    },
  };
  return store;
}

/** Команды пользователя (RPC 526) поверх той же памяти. */
export function fakeCommands(store) {
  const calls = [];
  const act = store.act;
  return {
    calls,
    // Как в 526: плательщик записывается после всех проверок проведения.
    async markPosting(actId, revision, payer = null) {
      calls.push("markPosting");
      if (act.status !== "posting") {
        if (act.status !== "pending") throw new Error("Акт ещё не отправлен в Quick Resto — дождитесь отправки");
        if (act.qrSyncedRevision == null || act.qrSyncedRevision < act.revision)
          throw new Error("Правка ещё не дошла до Quick Resto — подождите минуту и попробуйте снова");
      }
      if (act.revision !== revision) throw new Error("Акт изменили — обновите карточку и проверьте");
      if (act.status !== "posting") {
        act.status = "posting";
        act.revision += 1;
        act.qrSyncedRevision = act.revision;
      }
      if (payer) {
        act.payerPool = payer.pool;
        act.payerKey = payer.key;
      }
      return {
        id: act.id,
        revision: act.revision,
        kind: act.kind,
        createdBy: "author",
        payerPool: act.payerPool,
        payerKey: act.payerKey,
        docs: act.docs
          .filter((d) => !d.deleted)
          .map((d) => ({
            id: d.id,
            qrExternalId: d.qrExternalId,
            qrNumber: d.qrNumber,
            storeExternalId: d.storeExternalId,
            reasonExternalId: d.reasonExternalId,
            processed: d.processed,
          })),
      };
    },
    // Как в 526: смена статуса содержимое не меняет — отметка синхронизации идёт вместе с ревизией.
    async markPosted() {
      calls.push("markPosted");
      act.status = "posted";
      if (act.qrSyncedRevision === act.revision) act.qrSyncedRevision += 1;
      act.revision += 1;
    },
    // Как в 526: отмена проведения снимает ошибку прошлой попытки.
    async markUnposted() {
      calls.push("markUnposted");
      act.status = "pending";
      act.lastError = null;
      if (act.qrSyncedRevision === act.revision) act.qrSyncedRevision += 1;
      act.revision += 1;
      for (const d of act.docs) d.processed = false;
    },
  };
}

/**
 * Quick Resto в памяти. `opts` управляет сбоями. `opts.cooking` — порт актов
 * приготовления: `read` отдаёт `components` (`opts.components` — массив, null или функция
 * от документа), смена корреспондента — отказ, как у настоящего порта. `opts.processing` —
 * порт переработки: шапка с `fromStore`, корреспондента тоже нет. `opts.supply` — накладная:
 * поставщик и суммы; `opts.distort` портит записанную сумму, как это делает Quick Resto без цены.
 */
export function fakePort(opts = {}) {
  const docs = new Map();
  /** Окна поиска по метке: [с, по], мс. */
  const searches = [];
  const calls = [];
  /** Тела запросов записи: `{ op: "create" | "item", body }`. */
  const bodies = [];
  let nextId = 11069;
  let nextItem = 70799;
  const get = (id) => {
    const d = docs.get(id);
    if (!d) throw new Error(`Quick Resto вернул ошибку 404: нет акта ${id}`);
    return d;
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, opts.delayMs ?? 0));
  return {
    calls,
    searches,
    docs,
    bodies,
    opts,
    async preinitNumber() {
      calls.push("preinit");
      await tick();
      if (opts.failPreinit) throw opts.failPreinit;
      const live = [...docs.values()].filter((d) => !d.deleted).length;
      return opts.supply ? `ПН${100 + live}` : opts.processing ? `АП${1168 + live}` : opts.cooking ? `ПР${799 + live}` : `АС${2486 + live}`;
    },
    async create(body) {
      calls.push("create");
      bodies.push({ op: "create", body: structuredClone(body) });
      await tick();
      if (opts.failCreate) throw opts.failCreate;
      const id = nextId++;
      docs.set(id, {
        id,
        version: 0,
        documentNumber: body.documentNumber,
        comment: body.comment,
        className: body.className,
        store: body.store,
        ...(opts.supply ? { provider: body.provider, paid: false } : opts.cooking || opts.processing ? { fromStore: body.fromStore } : { discardReason: body.discardReason, customerType: body.customerType }),
        invoiceDate: body.invoiceDate,
        processed: false,
        processingState: "UNPROCESSED",
        deleted: false,
        invoiceItems: [],
      });
      if (opts.timeoutAfterCreate) {
        opts.timeoutAfterCreate = false;
        throw TIMEOUT();
      }
      return { id, documentNumber: body.documentNumber };
    },
    async createItem(documentId, body) {
      calls.push(`item:${documentId}`);
      bodies.push({ op: "item", documentId, body: structuredClone(body) });
      if (body.measureUnit == null) throw new Error("measureUnit пуст");
      const doc = get(documentId);
      const item = {
        id: nextItem++,
        product: body.product,
        productName: body.product.name,
        className: body.className,
        actualAmount: body.actualAmount,
        storeQuantity: opts.stock?.[body.product.id] ?? 10,
        costPrice: 12.99,
        ...(opts.supply ? { fixedTotalSum: body.fixedTotalSum + (opts.distort ?? 0), fixedVatSum: body.fixedVatSum } : {}),
      };
      doc.invoiceItems.push(item);
      return { id: item.id };
    },
    async read(id) {
      calls.push(`read:${id}`);
      const doc = structuredClone(get(id));
      if (opts.supply) {
        const sum = (key) => doc.invoiceItems.reduce((total, i) => total + i[key], 0);
        doc.totalSum = sum("fixedTotalSum");
        doc.totalNds = sum("fixedVatSum");
      }
      if (opts.readWithoutReason) delete doc.discardReason;
      if (opts.cooking) {
        const c = typeof opts.components === "function" ? opts.components(doc) : opts.components;
        doc.components = c === null ? null : structuredClone(c ?? []);
      }
      return doc;
    },
    async findByMarker(marker, since, till) {
      calls.push("find");
      searches.push([since, till]);
      return [...docs.values()]
        .filter((d) => !d.deleted && typeof d.comment === "string" && findMarker(d.comment) === marker)
        .map((d) => {
          const header = structuredClone(d);
          delete header.invoiceItems;
          if (opts.selectWithoutReason) delete header.discardReason;
          return header;
        });
    },
    async updateCustomer(document, employee) {
      calls.push(`customer:${document.id}:${employee.externalId}:${employee.shortName}`);
      if (opts.cooking) throw new Error("Только для списания");
      const d = get(document.id);
      d.customerType = "EMPLOYEE";
      d.operator = { id: employee.externalId };
      d.discardReason = null;
    },
    async restoreSpecial(document, reason) {
      calls.push(`special:${document.id}:${reason.id}`);
      if (opts.cooking) throw new Error("Только для списания");
      const d = get(document.id);
      d.customerType = "SPECIAL";
      d.operator = null;
      d.customerName = reason.description;
      d.discardReason = reason.raw;
    },
    // `opts.payment`: "lost" — запрос не дошёл, "silent" — записал и не ответил, "noop" — ответил и не
    // записал; `opts.failPayment` — отказ.
    async setPayment(document, payment) {
      calls.push(`payment:${document.id}:${payment ? `${payment.accountId}:${payment.paidAt}` : "off"}`);
      if (opts.failPayment) throw opts.failPayment;
      if (opts.payment === "lost") throw TIMEOUT();
      if (opts.payment === "noop") return;
      const d = get(document.id);
      d.version += 1;
      d.paid = payment !== null;
      d.paymentDate = payment?.paidAt ?? null;
      d.transactionAccount = payment && { id: payment.accountId, name: `Счёт ${payment.accountId}` };
      if (opts.payment === "silent") throw TIMEOUT();
    },
    async process(id) {
      calls.push(`process:${id}`);
      if (opts.failProcess?.has(id)) throw new Error("Quick Resto вернул ошибку 500: сбой");
      if (opts.processNoop) return;
      const d = get(id);
      d.processed = true;
      d.processingState = "PROCESSED";
    },
    async unprocess(id) {
      calls.push(`unprocess:${id}`);
      if (opts.failUnprocess?.has(id)) throw new Error("Quick Resto вернул ошибку 400: нельзя");
      const d = get(id);
      d.processed = false;
      // Приготовление после отмены сразу UNPROCESSED (проверено на проде), списание — через CANCELLING.
      d.processingState = opts.cooking || opts.processing || opts.supply ? "UNPROCESSED" : "CANCELLING";
      d.cancelReads = opts.cancelReads ?? 1;
    },
    async remove(document) {
      calls.push(`remove:${document.id}`);
      get(document.id).deleted = true;
    },
    async readProduct(className, id) {
      calls.push(`readProduct:${id}`);
      return opts.products?.[id] ?? null;
    },
    // Техкарта — строки `routecard/select` как есть: `opts.routeCards[id]` (по умолчанию —
    // одна строка), `opts.failRouteCard` — сбой.
    async routeCard(className, id) {
      calls.push(`routeCard:${id}`);
      if (opts.failRouteCard) throw opts.failRouteCard;
      return structuredClone(
        opts.routeCards?.[id] ?? [
          {
            cardProduct: { id: 2638, title: "Вода из фильтра", measureUnit: { name: "л" } },
            cardProductQty: 0.6,
            storeProductVersion: { pack: 0.9 },
            storeQuantity: 5,
          },
        ],
      );
    },
  };
}

/** Чтение, после которого «отмена проведения» доходит до UNPROCESSED. */
export function settleCancelling(port) {
  const read = port.read;
  port.read = async (id) => {
    const d = port.docs.get(id);
    if (d?.processingState === "CANCELLING") {
      d.cancelReads -= 1;
      if (d.cancelReads < 0) d.processingState = "UNPROCESSED";
    }
    return read(id);
  };
  return port;
}

/** Служебные записи сверки поверх той же памяти. */
export function fakeReconcileStore(store) {
  const act = store.act;
  return Object.assign(store, {
    async listReconcileActs() {
      const live = ["saved", "send_failed", "send_unknown", "pending", "posting"].includes(act.status);
      const closedOpen = ["rejected", "deleted"].includes(act.status) && act.docs.some((d) => !d.deleted);
      const postedWithError = act.status === "posted" && act.lastError !== null;
      return live || closedOpen || postedWithError
        ? [{ id: act.id, status: act.status, revision: act.revision, qrSyncedRevision: act.qrSyncedRevision, updatedAt: act.updatedAt, autoPost: act.autoPost, sendHold: act.sendHold }]
        : store.recheck
          ? [{ id: act.id, status: act.status, revision: act.revision, qrSyncedRevision: act.qrSyncedRevision, updatedAt: act.updatedAt, recheck: true }]
        : [];
    },
    async markPostedFromQr(snapshot) {
      store.calls.push({ op: "markPostedFromQr" });
      if (snapshot.status !== act.status || snapshot.revision !== act.revision) return false;
      act.status = "posted";
      act.revision += 1;
      for (const d of act.docs) if (!d.deleted) d.processed = true;
      return true;
    },
    async markDeletedFromQr(snapshot) {
      store.calls.push({ op: "markDeletedFromQr" });
      if (snapshot.status !== act.status || snapshot.revision !== act.revision) return false;
      act.status = "deleted";
      act.revision += 1;
      for (const d of act.docs) d.deleted = true;
      return true;
    },
    async markUnpostedFromQr(snapshot) {
      store.calls.push({ op: "markUnpostedFromQr" });
      if (act.status !== "posted" || snapshot.revision !== act.revision) return false;
      act.status = "pending";
      act.revision += 1;
      act.qrSyncedRevision = act.revision;
      act.lastError = null;
      for (const d of act.docs) d.processed = false;
      return true;
    },
    async clearLastError(snapshot) {
      store.calls.push({ op: "clearLastError" });
      if (act.status !== snapshot.status || snapshot.revision !== act.revision) return false;
      act.lastError = null;
      return true;
    },
    async markDocsGoneInQr(snapshot, ids) {
      store.calls.push({ op: "markDocsGoneInQr", ids });
      if (act.status !== "pending" || snapshot.revision !== act.revision) return false;
      act.qrSyncedRevision = null;
      for (const d of act.docs) if (ids.includes(d.id)) d.deleted = true;
      return true;
    },
  });
}

let actSeq = 0;
/** Уникальный id акта: сверка помнит время последней проверки акта в памяти процесса. */
export function uniqueActId() {
  actSeq += 1;
  return `33333333-3333-4333-8333-${String(actSeq).padStart(12, "0")}`;
}
