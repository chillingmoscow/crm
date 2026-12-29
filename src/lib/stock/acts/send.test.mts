import { test } from "node:test";
import assert from "node:assert/strict";
import { sendStockAct, syncStockActEdits, removeStockActDrafts } from "./send.ts";
import { SCOPE, fakePort, fakeStore, line, makeAct, makeCookingAct, portFor, TIMEOUT } from "./fakes.mts";

const NOW = Date.UTC(2026, 11, 19, 20, 0, 30);
const deps = (store, port, kind = "writeoff") => ({ db: store, portFor: portFor(port, kind), now: () => NOW, scope: SCOPE });
const count = (port, prefix) => port.calls.filter((c) => c.startsWith(prefix)).length;

test("двойной вызов — один акт в Quick Resto", async () => {
  const store = fakeStore(makeAct());
  const port = fakePort();
  const first = await sendStockAct(deps(store, port), store.act.id);
  assert.deepEqual(first, { status: "pending" });
  const callsAfterFirst = port.calls.length;
  const second = await sendStockAct(deps(store, port), store.act.id);
  assert.deepEqual(second, { status: "pending" });
  assert.equal(count(port, "create"), 1);
  assert.equal(port.calls.length, callsAfterFirst, "повтор по отправленному акту в Quick Resto не ходит");
  assert.equal(store.act.status, "pending");
  assert.equal(store.act.qrSyncedRevision, 1);
  assert.equal(store.act.docs.length, 1);
  assert.equal(store.act.docs[0].qrExternalId, 11069);
  assert.equal(store.act.docs[0].qrNumber, "АС2486");
  const doc = port.docs.get(11069);
  assert.equal(doc.comment, `(Sheerly ${store.act.id.slice(0, 8)})`);
  assert.equal(doc.invoiceDate, store.act.occurredAt);
  assert.equal(doc.invoiceItems.length, 1);
  assert.equal(doc.invoiceItems[0].actualAmount, 0.5);
});

test("одновременные вызовы по одному акту — один акт в Quick Resto", async () => {
  const store = fakeStore(makeAct());
  const port = fakePort({ delayMs: 5 });
  const [a, b] = await Promise.all([
    sendStockAct(deps(store, port), store.act.id),
    sendStockAct(deps(store, port), store.act.id),
  ]);
  assert.equal(a.status, "pending");
  assert.equal(b.status, "pending");
  assert.equal(count(port, "create"), 1);
});

test("таймаут после создания — send_unknown; повтор находит акт по метке и не создаёт второй", async () => {
  const store = fakeStore(
    makeAct({ lines: [line({ id: "l1", product: 2798, quantity: 0.5 }), line({ id: "l2", product: 2799, quantity: 2 })] }),
  );
  const port = fakePort({ timeoutAfterCreate: true });
  const first = await sendStockAct(deps(store, port), store.act.id);
  assert.equal(first.status, "send_unknown");
  assert.match(first.error, /Quick Resto не ответил/);
  assert.equal(store.act.status, "send_unknown");
  assert.equal(store.act.docs.length, 1, "попытка записана, номер документа ещё неизвестен");
  assert.equal(store.act.docs[0].qrExternalId, null);

  const second = await sendStockAct(deps(store, port), store.act.id);
  assert.deepEqual(second, { status: "pending" });
  assert.equal(count(port, "create"), 1, "второй акт не создан");
  assert.equal(count(port, "find"), 2, "по одному поиску на попытку");
  assert.equal(store.act.docs[0].qrExternalId, 11069);
  assert.equal(port.docs.get(11069).invoiceItems.length, 2, "недостающие строки дописаны");
  assert.equal(store.act.status, "pending");
});

test("две группы (разные причины) — два документа", async () => {
  const store = fakeStore(
    makeAct({
      lines: [
        line({ id: "l1", product: 2798, quantity: 0.5, reason: 7 }),
        line({ id: "l2", product: 2799, quantity: 1, reason: 8 }),
        line({ id: "l3", product: 2800, quantity: 3, reason: 7 }),
      ],
    }),
  );
  const port = fakePort();
  const r = await sendStockAct(deps(store, port), store.act.id);
  assert.deepEqual(r, { status: "pending" });
  assert.equal(count(port, "create"), 2);
  assert.equal(count(port, "find"), 1, "поиск по метке — один на попытку, не на группу");
  assert.deepEqual(
    store.act.docs.map((d) => [d.reasonExternalId, d.qrExternalId]).sort(),
    [[7, 11069], [8, 11070]],
  );
  assert.equal(port.docs.get(11069).invoiceItems.length, 2);
  assert.equal(port.docs.get(11070).invoiceItems.length, 1);
  assert.equal(port.docs.get(11070).customerType, "SPECIAL");
  assert.equal(port.docs.get(11070).discardReason.id, 8);
});

test("сбой до создания — send_failed, акт в Quick Resto не создан", async () => {
  const store = fakeStore(makeAct());
  const port = fakePort({ failPreinit: new Error("Quick Resto вернул ошибку 400: bad request") });
  const r = await sendStockAct(deps(store, port), store.act.id);
  assert.equal(r.status, "send_failed");
  assert.match(r.error, /Quick Resto/);
  assert.equal(count(port, "create"), 0);
  assert.equal(store.act.status, "send_failed");
});

test("отказ в создании (ответ с ошибкой) — send_failed, а не send_unknown", async () => {
  const store = fakeStore(makeAct());
  const port = fakePort({ failCreate: new Error("Quick Resto вернул ошибку 400: entityNotFound") });
  const r = await sendStockAct(deps(store, port), store.act.id);
  assert.equal(r.status, "send_failed");
});

test("обрыв на создании — send_unknown", async () => {
  const store = fakeStore(makeAct());
  const port = fakePort({ failCreate: TIMEOUT() });
  const r = await sendStockAct(deps(store, port), store.act.id);
  assert.equal(r.status, "send_unknown");
});

test("без единицы измерения у товара — строка не уходит, send_failed по-русски", async () => {
  const store = fakeStore(makeAct({ lines: [line({ id: "l1", product: 2798, quantity: 1, payload: {} })] }));
  store.act.lines[0].measureUnit = { id: null, name: null, fullName: null, code: null };
  const port = fakePort({ products: { 2798: { id: 2798, className: "X", name: "Табак" } } });
  const r = await sendStockAct(deps(store, port), store.act.id);
  assert.equal(r.status, "send_failed");
  assert.match(r.error, /единиц/);
  assert.equal(count(port, "readProduct"), 1, "без объекта товара в каталоге читаем его из Quick Resto");
  assert.equal(count(port, "create"), 0);
});

test("единица из каталога: заглушка measureUnit дополняется классом и названием", async () => {
  const store = fakeStore(makeAct());
  const port = fakePort();
  await sendStockAct(deps(store, port), store.act.id);
  const item = port.docs.get(11069).invoiceItems[0];
  assert.equal(item.product.id, 2798);
  assert.equal(count(port, "readProduct"), 0);
});

test("правка: изменённая группа пересоздаётся, исчезнувшая удаляется", async () => {
  const store = fakeStore(
    makeAct({
      lines: [
        line({ id: "l1", product: 2798, quantity: 0.5, reason: 7 }),
        line({ id: "l2", product: 2799, quantity: 1, reason: 8 }),
      ],
    }),
  );
  const port = fakePort();
  await sendStockAct(deps(store, port), store.act.id);
  assert.equal(store.act.docs.length, 2);

  // Правка: количество в группе «Прочее» изменилось, группа «Бой посуды» убрана.
  store.act.revision = 2;
  store.act.lines = [line({ id: "l1", product: 2798, quantity: 0.7, reason: 7 })];
  const r = await syncStockActEdits(deps(store, port), store.act.id);
  assert.deepEqual(r, { status: "pending" });
  assert.equal(port.docs.get(11069).deleted, true, "старый черновик группы удалён");
  assert.equal(port.docs.get(11070).deleted, true, "исчезнувшая группа удалена");
  const live = store.act.docs.filter((d) => !d.deleted);
  assert.equal(live.length, 1);
  assert.equal(port.docs.get(live[0].qrExternalId).invoiceItems[0].actualAmount, 0.7);
  assert.equal(store.act.qrSyncedRevision, 2);
});

test("правка без изменений в группе — черновик не трогается", async () => {
  const store = fakeStore(makeAct());
  const port = fakePort();
  await sendStockAct(deps(store, port), store.act.id);
  store.act.revision = 2;
  const r = await syncStockActEdits(deps(store, port), store.act.id);
  assert.deepEqual(r, { status: "pending" });
  assert.equal(count(port, "create"), 1);
  assert.equal(count(port, "remove"), 0);
  assert.equal(store.act.qrSyncedRevision, 2);
});

test("правка даты: черновик пересоздаётся с новой датой, журнал прежнего месяца обновляется", async () => {
  const store = fakeStore(makeAct());
  const port = fakePort();
  const refreshed = [];
  const d = { ...deps(store, port), followUp: { afterPosted: async () => null, refreshJournal: async (_, dates) => void refreshed.push(dates) } };
  await sendStockAct(d, store.act.id);
  const before = store.act.occurredAt;
  assert.deepEqual(refreshed, [], "обычная отправка журнал не трогает");

  store.act.revision = 2;
  store.act.occurredAt = Date.UTC(2026, 10, 28, 15, 0, 0);
  assert.deepEqual(await syncStockActEdits(d, store.act.id), { status: "pending" });
  assert.equal(port.docs.get(11069).deleted, true);
  const [live] = store.act.docs.filter((x) => !x.deleted);
  assert.equal(port.docs.get(live.qrExternalId).invoiceDate, store.act.occurredAt);
  assert.deepEqual(refreshed, [[before]]);

  // Дата та же — правка количества журнал прежних дат не трогает.
  store.act.revision = 3;
  store.act.lines = [line({ id: "l1", product: 2798, quantity: 2 })];
  await syncStockActEdits(d, store.act.id);
  assert.equal(refreshed.length, 1);
});

test("поиск по метке идёт по дате акта, а после неясного создания и правки — по всем датам", async () => {
  const day = 24 * 60 * 60_000;
  const store = fakeStore(makeAct({ occurredAt: Date.UTC(2026, 9, 3, 12, 0, 0) }));
  const port = fakePort({ timeoutAfterCreate: true });
  await sendStockAct(deps(store, port), store.act.id);
  assert.equal(store.act.status, "send_unknown");
  const [since, till] = port.searches[0];
  assert.ok(since < store.act.occurredAt && till > store.act.occurredAt && till - since < day);

  // Дату сменили раньше, чем узнали исход: черновик с прежней датой должен найтись.
  store.act.revision = 2;
  store.act.occurredAt = Date.UTC(2026, 11, 18, 12, 0, 0);
  assert.deepEqual(await syncStockActEdits(deps(store, port), store.act.id), { status: "pending" });
  const wide = port.searches[1];
  assert.ok(wide[0] < Date.UTC(2026, 9, 3) && wide[1] >= NOW);
  assert.equal([...port.docs.values()].filter((x) => !x.deleted).length, 1, "второго акта нет");
});

test("разные акты пишутся в Quick Resto по очереди: номер и создание не перемешиваются", async () => {
  const a = fakeStore(makeAct());
  const b = fakeStore(makeAct({ id: "22222222-2222-4222-8222-222222222222" }));
  const port = fakePort({ delayMs: 5 });
  await Promise.all([sendStockAct(deps(a, port), a.act.id), sendStockAct(deps(b, port), b.act.id)]);
  const seq = port.calls.filter((c) => c === "preinit" || c === "create");
  assert.deepEqual(seq, ["preinit", "create", "preinit", "create"]);
  const numbers = [...port.docs.values()].map((d) => d.documentNumber).sort();
  assert.deepEqual(numbers, ["АС2486", "АС2487"]);
});

test("удаление отклонённого акта: известный черновик и найденный по метке убираются", async () => {
  const store = fakeStore(
    makeAct({
      lines: [
        line({ id: "l1", product: 2798, quantity: 0.5, reason: 7 }),
        line({ id: "l2", product: 2799, quantity: 1, reason: 8 }),
      ],
    }),
  );
  const port = fakePort();
  await sendStockAct(deps(store, port), store.act.id);
  // Номер второго документа потерялся (как после таймаута).
  store.act.docs[1].qrExternalId = null;
  store.act.status = "rejected";
  const r = await removeStockActDrafts(deps(store, port), store.act.id);
  assert.deepEqual(r, { ok: true });
  assert.equal(port.docs.get(11069).deleted, true);
  assert.equal(port.docs.get(11070).deleted, true);
  assert.ok(store.act.docs.every((d) => d.deleted));
  assert.equal(store.act.status, "rejected", "статус отклонённого акта не меняется");
});

test("C1: запись итога упала после создания — повтор не создаёт второй документ", async () => {
  const store = fakeStore(makeAct());
  const port = fakePort();
  store.failRecordOnce = true;
  await assert.rejects(sendStockAct(deps(store, port), store.act.id));
  assert.equal(store.act.status, "saved", "итог не записан — акт свежий, без документов");
  assert.equal(store.act.docs.length, 0);
  const r = await sendStockAct(deps(store, port), store.act.id);
  assert.deepEqual(r, { status: "pending" });
  assert.equal(count(port, "create"), 1, "второй документ не создан");
  assert.equal(store.act.docs[0].qrExternalId, 11069);
  assert.equal(port.docs.get(11069).invoiceItems.length, 1);
});

test("C1: правка «удалить → создать» не записалась — повтор находит новый документ", async () => {
  const store = fakeStore(makeAct());
  const port = fakePort();
  await sendStockAct(deps(store, port), store.act.id);
  store.act.revision = 2;
  store.act.lines = [line({ id: "l1", product: 2798, quantity: 0.7 })];
  store.failRecordOnce = true;
  await assert.rejects(syncStockActEdits(deps(store, port), store.act.id));
  assert.equal(port.docs.get(11069).deleted, true);
  assert.equal(store.act.docs[0].qrExternalId, 11069, "в базе остался старый документ");
  const r = await syncStockActEdits(deps(store, port), store.act.id);
  assert.deepEqual(r, { status: "pending" });
  assert.equal(count(port, "create"), 2, "только исходный и пересозданный");
  const live = store.act.docs.filter((d) => !d.deleted);
  assert.deepEqual(live.map((d) => d.qrExternalId), [11070]);
  assert.equal(port.docs.get(11070).invoiceItems[0].actualAmount, 0.7);
});

test("I1: причина не пришла в поиске, на складе две причины — дочитываем, чужой черновик не трогаем", async () => {
  const store = fakeStore(
    makeAct({
      lines: [
        line({ id: "l1", product: 2798, quantity: 0.5, reason: 7 }),
        line({ id: "l2", product: 2799, quantity: 1, reason: 8 }),
      ],
    }),
  );
  const port = fakePort({ selectWithoutReason: true });
  store.failRecordOnce = true;
  await assert.rejects(sendStockAct(deps(store, port), store.act.id));
  const r = await sendStockAct(deps(store, port), store.act.id);
  assert.deepEqual(r, { status: "pending" });
  assert.equal(count(port, "remove"), 0, "черновик второй группы не удалён");
  assert.equal(count(port, "create"), 2);
  assert.deepEqual(
    store.act.docs.map((d) => [d.reasonExternalId, d.qrExternalId]).sort(),
    [[7, 11069], [8, 11070]],
  );
});

test("I1: причину не удалось узнать и чтением — ошибка, акт остаётся «проверить»", async () => {
  const store = fakeStore(
    makeAct({
      lines: [
        line({ id: "l1", product: 2798, quantity: 0.5, reason: 7 }),
        line({ id: "l2", product: 2799, quantity: 1, reason: 8 }),
      ],
    }),
  );
  const port = fakePort({ selectWithoutReason: true, readWithoutReason: true });
  store.failRecordOnce = true;
  await assert.rejects(sendStockAct(deps(store, port), store.act.id));
  const r = await sendStockAct(deps(store, port), store.act.id);
  assert.equal(r.status, "send_unknown");
  assert.equal(count(port, "create"), 2, "второй раз не создаём");
  assert.equal(count(port, "remove"), 0);
});

test("финальное ревью п. 1: акт другого заведения не отправляется и не убирается", async () => {
  const store = fakeStore(makeAct());
  const port = fakePort();
  const foreign = { ...deps(store, port), scope: { accountId: "acc", venueId: "другое" } };
  await assert.rejects(sendStockAct(foreign, store.act.id), /Акт не найден/);
  store.act.status = "deleted";
  await assert.rejects(removeStockActDrafts(foreign, store.act.id), /Акт не найден/);
  assert.deepEqual(port.calls, []);
  assert.equal(store.calls.length, 0);
});

test("финальное ревью п. 7: у группы два известных черновика — лишний убирается", async () => {
  const store = fakeStore(makeAct());
  const port = fakePort();
  assert.equal((await sendStockAct(deps(store, port), store.act.id)).status, "pending");
  // Второй живой черновик той же группы, о котором база знает (прежняя попытка).
  const first = port.docs.get(11069);
  const extra = await port.create({ ...first, documentNumber: "АС9999" });
  port.docs.get(extra.id).invoiceItems = structuredClone(first.invoiceItems);
  store.act.docs.push({ id: "doc-extra", storeExternalId: 1, reasonExternalId: 7, qrExternalId: extra.id, qrNumber: "АС9999", processed: false, deleted: false });
  store.act.revision += 1;
  port.calls.length = 0;

  const r = await sendStockAct(deps(store, port), store.act.id);
  assert.equal(r.status, "pending");
  assert.ok(port.calls.includes(`remove:${extra.id}`));
  assert.ok(!port.calls.includes("remove:11069"));
  assert.ok(!port.calls.includes("create"), "свой черновик группы остаётся");
  assert.equal(port.docs.get(extra.id).deleted, true);
  assert.equal(port.docs.get(11069).deleted, false);
  assert.deepEqual(store.act.docs.filter((d) => !d.deleted).map((d) => d.qrExternalId), [11069]);
});

test("финальное ревью п. 4: убрали черновики удалённого акта — журнал «Списаний» обновляется", async () => {
  const store = fakeStore(makeAct());
  const port = fakePort();
  const refreshed = [];
  const withJournal = {
    ...deps(store, port),
    followUp: {
      async afterPosted() {
        return null;
      },
      async refreshJournal(scope) {
        refreshed.push(scope);
      },
    },
  };
  await sendStockAct(withJournal, store.act.id);
  store.act.status = "deleted";
  assert.deepEqual(await removeStockActDrafts(withJournal, store.act.id), { ok: true });
  assert.deepEqual(refreshed, [SCOPE]);
  // Повтор: убирать нечего — журнал не дёргается.
  assert.deepEqual(await removeStockActDrafts(withJournal, store.act.id), { ok: true });
  assert.deepEqual(refreshed, [SCOPE]);
});

// ---------------------------------------------------------------------------
// Приготовление
// ---------------------------------------------------------------------------

const COOKING_CLASS = "ru.edgex.quickresto.modules.warehouse.documents.cooking.CookingInvoice";
const COOKING_ITEM_CLASS = "ru.edgex.quickresto.modules.warehouse.documents.items.cooking.CookingItem";

test("приготовление — один «ПР» на склад, строки через тело выхода", async () => {
  const store = fakeStore(
    makeCookingAct({
      lines: [
        line({ id: "l1", product: 1231, quantity: 0.01, reason: null, store: 1, kind: "semi_finished" }),
        line({ id: "l2", product: 1232, quantity: 2, reason: null, store: 1, kind: "dish" }),
        line({ id: "l3", product: 1233, quantity: 1, reason: null, store: 2, kind: "semi_finished" }),
      ],
    }),
  );
  const port = fakePort({ cooking: true });
  const r = await sendStockAct(deps(store, port, "cooking"), store.act.id);
  assert.deepEqual(r, { status: "pending" });
  assert.equal(count(port, "create"), 2, "по документу на склад");
  assert.deepEqual(
    store.act.docs.map((d) => [d.storeExternalId, d.reasonExternalId, d.qrNumber]).sort(),
    [
      [1, null, "ПР799"],
      [2, null, "ПР800"],
    ],
  );
  const headers = port.bodies.filter((b) => b.op === "create").map((b) => b.body);
  for (const h of headers) {
    assert.equal(h.className, COOKING_CLASS);
    assert.deepEqual(h.fromStore, h.store, "расход и выход — один склад");
    assert.equal(h.comment, `(Sheerly ${store.act.id.slice(0, 8)})`);
    assert.equal(h.invoiceDate, store.act.occurredAt);
    assert.ok(!("discardReason" in h) && !("customerType" in h), "причины и корреспондента у приготовления нет");
  }
  const items = port.bodies.filter((b) => b.op === "item").map((b) => b.body);
  assert.equal(items.length, 3);
  for (const item of items) {
    assert.equal(item.className, COOKING_ITEM_CLASS);
    assert.ok(!("effectiveAmount" in item), "расход по техкарте Quick Resto считает сам");
  }
  assert.deepEqual(
    items.map((i) => [i.product.id, i.actualAmount]).sort((a, b) => a[0] - b[0]),
    [
      [1231, 0.01],
      [1232, 2],
      [1233, 1],
    ],
  );
  assert.equal(port.docs.get(11069).invoiceItems.length + port.docs.get(11070).invoiceItems.length, 3);
});

test("приготовление: таймаут после создания — повтор находит акт по метке, второго create нет", async () => {
  const store = fakeStore(makeCookingAct());
  const port = fakePort({ cooking: true, timeoutAfterCreate: true });
  const first = await sendStockAct(deps(store, port, "cooking"), store.act.id);
  assert.equal(first.status, "send_unknown");
  assert.equal(store.act.docs[0].qrExternalId, null);

  const second = await sendStockAct(deps(store, port, "cooking"), store.act.id);
  assert.deepEqual(second, { status: "pending" });
  assert.equal(count(port, "create"), 1, "второй акт не создан");
  assert.equal(count(port, "find"), 2);
  assert.equal(store.act.docs[0].qrExternalId, 11069);
  assert.equal(store.act.docs[0].qrNumber, "ПР799");
  assert.equal(port.docs.get(11069).invoiceItems.length, 1, "выход дописан");
});

test("приготовление: позиция не полуфабрикат и не блюдо — не отправляется", async () => {
  const store = fakeStore(makeCookingAct({ lines: [line({ id: "l1", product: 90, quantity: 1, reason: null })] }));
  const port = fakePort({ cooking: true });
  const r = await sendStockAct(deps(store, port, "cooking"), store.act.id);
  assert.equal(r.status, "send_failed");
  assert.match(r.error, /полуфабрикат или блюдо/);
  assert.equal(count(port, "create"), 0);
});

test("приготовление: правка пересоздаёт черновик «ПР» (удалить старый → поиск по метке → создать)", async () => {
  const store = fakeStore(makeCookingAct());
  const port = fakePort({ cooking: true });
  assert.equal((await sendStockAct(deps(store, port, "cooking"), store.act.id)).status, "pending");
  store.act.revision = 2;
  store.act.lines = [line({ id: "l1", product: 1231, quantity: 0.02, reason: null, kind: "semi_finished" })];
  port.calls.length = 0;
  const r = await syncStockActEdits(deps(store, port, "cooking"), store.act.id);
  assert.deepEqual(r, { status: "pending" });
  const order = port.calls.filter((c) => c === "remove:11069" || c === "find" || c === "create");
  assert.deepEqual(order, ["remove:11069", "find", "create"]);
  assert.equal(port.docs.get(11069).deleted, true);
  const live = store.act.docs.filter((d) => !d.deleted);
  assert.deepEqual(live.map((d) => [d.qrExternalId, d.reasonExternalId]), [[11070, null]]);
  assert.equal(port.docs.get(11070).invoiceItems[0].actualAmount, 0.02);
  assert.equal(port.docs.get(11070).className, COOKING_CLASS);
  assert.equal(store.act.qrSyncedRevision, 2);
});

test("приготовление: отклонённый акт — черновик «ПР» убирается", async () => {
  const store = fakeStore(makeCookingAct());
  const port = fakePort({ cooking: true });
  assert.equal((await sendStockAct(deps(store, port, "cooking"), store.act.id)).status, "pending");
  store.act.status = "rejected";
  const r = await removeStockActDrafts(deps(store, port, "cooking"), store.act.id);
  assert.deepEqual(r, { ok: true });
  assert.ok(port.calls.includes("remove:11069"));
  assert.equal(port.docs.get(11069).deleted, true);
  assert.ok(store.act.docs.every((d) => d.deleted));
});

test("финальное ревью II п. 12: убрали черновики приготовления — журнал «Списаний» не трогается", async () => {
  const store = fakeStore(makeCookingAct());
  const port = fakePort({ cooking: true });
  const refreshed = [];
  const withJournal = {
    ...deps(store, port, "cooking"),
    followUp: {
      async afterPosted() {
        return null;
      },
      async refreshJournal(scope) {
        refreshed.push(scope);
      },
    },
  };
  await sendStockAct(withJournal, store.act.id);
  store.act.status = "deleted";
  assert.deepEqual(await removeStockActDrafts(withJournal, store.act.id), { ok: true });
  assert.equal(port.docs.get(11069).deleted, true);
  assert.deepEqual(refreshed, []);
});
