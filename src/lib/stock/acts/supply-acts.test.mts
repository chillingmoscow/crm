// Накладная: отправка, правка, проведение, отмена и сверка.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SUPPLY_HEADER_ERROR, SUPPLY_PAID_ERROR, SUPPLY_SUM_ERROR } from "./supply-doc.ts";
import { isSupplyPaidInQr, removeStockActDrafts, sendStockAct, syncStockActEdits } from "./send.ts";
import { postStockAct, SUPPLY_DIFFERS, unpostStockAct } from "./post.ts";
import { reconcileStockActs } from "./reconcile.ts";
import { SCOPE, fakeCommands, fakePort, fakeReconcileStore, fakeStore, makeSupplyAct, portFor, uniqueActId } from "./fakes.mts";

const NOW = Date.UTC(2026, 11, 19, 20, 0, 30);
const MIN = 60_000;
const count = (port, prefix) => port.calls.filter((c) => c.startsWith(prefix)).length;

function setup(over = {}, opts = {}) {
  const store = fakeReconcileStore(fakeStore(makeSupplyAct({ id: uniqueActId(), ...over })));
  store.act.updatedAt = NOW;
  const port = fakePort({ supply: true, ...opts });
  const commands = fakeCommands(store);
  const refreshed = [];
  let now = NOW;
  const deps = {
    db: store,
    portFor: portFor(port, "supply"),
    commands,
    now: () => now,
    scope: SCOPE,
    sleep: async () => {},
    followUp: {
      afterPosted: async () => assert.fail("удержание и журнал «Списаний» накладной не касаются"),
      refreshJournal: async () => assert.fail("журнал «Списаний» накладной не касается"),
      refreshSupplies: async (scope) => void refreshed.push(scope),
    },
  };
  return { store, port, commands, deps, refreshed, act: store.act, at: (ms) => (now = ms) };
}
async function sent(over = {}, opts = {}) {
  const s = setup(over, opts);
  assert.deepEqual(await sendStockAct(s.deps, s.act.id), { status: "pending" });
  return s;
}
const edit = (act, change) => {
  change(act);
  act.revision += 1;
};

test("номер из бумаги: документ создаётся с ним, номер у Quick Resto не просим", async () => {
  const { port, act, refreshed } = await sent();
  assert.equal(count(port, "preinit"), 0);
  const doc = port.docs.get(11069);
  assert.equal(doc.documentNumber, "УТ-17");
  assert.deepEqual(doc.provider, { id: 501, className: "Organization" });
  assert.equal(doc.store.id, 1);
  assert.deepEqual(doc.invoiceItems.map((i) => [i.product.id, i.actualAmount, i.fixedTotalSum, i.fixedVatSum]), [
    [2798, 3, 1000, 180.33],
    [2799, 0.5, 250.5, 0],
  ]);
  assert.equal(act.docs[0].qrNumber, "УТ-17");
  assert.deepEqual(refreshed, [SCOPE], "список накладных перечитывается");
});

test("«Без номера»: номер даёт Quick Resto", async () => {
  const supply = { ...makeSupplyAct().supply, number: "" };
  const { port, act } = await sent({ supply });
  assert.equal(count(port, "preinit"), 1);
  assert.equal(act.docs[0].qrNumber, "ПН100");
});

for (const [name, change] of [
  ["сумма", (a) => (a.lines[0].amountCents = 110000)],
  ["ставка НДС", (a) => (a.lines[1].vatRate = 22)],
  ["поставщик", (a) => (a.supply.supplierExternalId = "502")],
  ["номер", (a) => (a.supply.number = "УТ-18")],
  ["номер убрали", (a) => (a.supply.number = "")],
]) {
  test(`правка «${name}» доходит до Quick Resto: старый черновик удалён, новый создан`, async () => {
    const { port, deps, act } = await sent();
    edit(act, change);
    assert.deepEqual(await syncStockActEdits(deps, act.id), { status: "pending" });
    assert.equal(port.docs.get(11069).deleted, true);
    assert.equal(port.docs.get(11070).deleted, false);
    assert.equal(act.docs.filter((d) => !d.deleted).length, 1);
    assert.equal(act.qrSyncedRevision, act.revision);
  });
}

test("сумма не сошлась: черновик убран, накладная ждёт человека, фоновая сверка не повторяет", async () => {
  const { port, deps, act, at } = setup({}, { distort: 5 });
  assert.deepEqual(await sendStockAct(deps, act.id), { status: "send_failed", error: SUPPLY_SUM_ERROR });
  assert.equal(port.docs.get(11069).deleted, true);
  assert.equal(act.sendHold, true);
  at(NOW + 60 * MIN);
  await reconcileStockActs(deps);
  assert.equal(count(port, "create"), 1);
  // Повтор рукой: Quick Resto записал верно — отметка снята.
  port.opts.distort = 0;
  assert.deepEqual(await sendStockAct(deps, act.id), { status: "pending" });
  assert.equal(act.sendHold, false);
  assert.equal(count(port, "create"), 2);
});

test("Quick Resto записал другой номер: причина названа верно, а не «сумма»", async () => {
  const { port, deps, act } = setup();
  const read = port.read.bind(port);
  port.read = async (id) => ({ ...(await read(id)), documentNumber: "УТ-17/1" });
  assert.deepEqual(await sendStockAct(deps, act.id), { status: "send_failed", error: SUPPLY_HEADER_ERROR });
  assert.equal(act.sendHold, true);
});

test("черновик отметили оплаченным в Quick Resto: правка и удаление его не трогают", async () => {
  const { port, deps, act } = await sent();
  assert.equal(await isSupplyPaidInQr(deps, act.id), false);
  port.docs.get(11069).paid = true;
  assert.equal(await isSupplyPaidInQr(deps, act.id), true);
  edit(act, (a) => (a.lines[0].amountCents = 120000));
  assert.deepEqual(await syncStockActEdits(deps, act.id), { status: "send_failed", error: SUPPLY_PAID_ERROR });
  act.status = "deleted";
  assert.deepEqual(await removeStockActDrafts(deps, act.id), { ok: false, error: SUPPLY_PAID_ERROR });
  assert.equal(port.docs.get(11069).deleted, false);
  assert.equal(count(port, "create"), 1);
});

test("Quick Resto не ответил на вопрос об оплате — правке не мешаем", async () => {
  const { port, deps, act } = await sent();
  port.read = async () => {
    throw new Error("timed out");
  };
  assert.equal(await isSupplyPaidInQr(deps, act.id), false);
});

test("обрыв после создания: повтор находит накладную по метке, второй не создаёт", async () => {
  const { port, deps, act } = setup({}, { timeoutAfterCreate: true });
  assert.equal((await sendStockAct(deps, act.id)).status, "send_unknown");
  assert.deepEqual(await sendStockAct(deps, act.id), { status: "pending" });
  assert.equal(count(port, "create"), 1);
  assert.equal(port.docs.get(11069).invoiceItems.length, 2);
});

test("ставки НДС нет в справочнике или поставщик пропал — документ не создаётся", async () => {
  for (const patch of [{ vatIds: new Map([[0, 1]]) }, { supplierClass: null }]) {
    const { port, deps, act } = setup({ supply: { ...makeSupplyAct().supply, ...patch } });
    const r = await sendStockAct(deps, act.id);
    assert.equal(r.status, "send_failed");
    assert.match(r.error, /справочник/);
    assert.equal(count(port, "create"), 0);
  }
});

test("проведение: без нехватки и плательщика, список перечитывается", async () => {
  const { port, deps, act, refreshed } = await sent({}, { stock: { 2798: 0 } });
  const r = await postStockAct(deps, act.id, act.revision);
  assert.deepEqual(r, { ok: true, shortages: [], notice: null });
  assert.equal(act.status, "posted");
  assert.equal(port.docs.get(11069).processed, true);
  assert.equal(refreshed.length, 2);
});

test("черновик в Quick Resto поправили — проведение отказывает до начала", async () => {
  const { port, deps, act, commands } = await sent();
  port.docs.get(11069).invoiceItems[0].fixedTotalSum = 900;
  assert.deepEqual(await postStockAct(deps, act.id, act.revision), { ok: false, error: SUPPLY_DIFFERS });
  assert.equal(act.status, "pending");
  assert.deepEqual(commands.calls, []);
});

test("отмена проведения: оплаченная или связанная накладная — отказ до изменений в Quick Resto", async () => {
  const { port, deps, act, commands } = await sent();
  await postStockAct(deps, act.id, act.revision);
  port.docs.get(11069).paid = true;
  const paid = await unpostStockAct(deps, act.id);
  assert.equal(paid.ok, false);
  assert.match(paid.error, /оплаченной/);
  port.docs.get(11069).paid = false;
  commands.checkUnpost = async () => {
    throw new Error("Накладная связана с расходом — сначала снимите связь");
  };
  assert.match((await unpostStockAct(deps, act.id)).error, /связана с расходом/);
  assert.equal(count(port, "unprocess"), 0);
  assert.equal(act.status, "posted");
  commands.checkUnpost = async () => {};
  assert.deepEqual(await unpostStockAct(deps, act.id), { ok: true });
  assert.equal(act.status, "pending");
});

test("сверка: проведение сняли или накладную удалили прямо в Quick Resto", async () => {
  for (const [change, status] of [
    [(d) => (d.processed = false), "pending"],
    [(d) => (d.deleted = true), "deleted"],
    [() => {}, "posted"],
  ]) {
    const { store, port, deps, act, at } = await sent();
    await postStockAct(deps, act.id, act.revision);
    change(port.docs.get(11069));
    store.recheck = true;
    at(NOW + 60 * MIN);
    await reconcileStockActs(deps);
    assert.equal(act.status, status);
  }
});
