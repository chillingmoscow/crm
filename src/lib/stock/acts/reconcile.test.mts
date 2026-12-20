import { test } from "node:test";
import assert from "node:assert/strict";
import { sendStockAct } from "./send.ts";
import { reconcileStockActs } from "./reconcile.ts";
import { SCOPE, fakePort, fakeReconcileStore, fakeStore, line, makeAct, makeCookingAct, portFor, uniqueActId } from "./fakes.mts";

const SENT_AT = Date.UTC(2026, 11, 19, 20, 0, 30);
const MIN = 60_000;

async function setup(actOver = {}, portOpts = {}) {
  const store = fakeReconcileStore(fakeStore(makeAct({ id: uniqueActId(), ...actOver })));
  const port = fakePort(portOpts);
  const kind = store.act.kind;
  const followed = [];
  const refreshed = [];
  let now = SENT_AT;
  const deps = {
    db: store,
    portFor: portFor(port, kind),
    now: () => now,
    scope: SCOPE,
    followUp: {
      async afterPosted(info) {
        followed.push(info);
        return null;
      },
      async refreshJournal(scope) {
        refreshed.push(scope);
      },
    },
  };
  const sent = await sendStockAct(deps, store.act.id);
  store.act.updatedAt = SENT_AT;
  return { store, port, deps, followed, refreshed, sent, at: (ms) => (now = ms) };
}

test("проведённый прямо в Quick Resto акт становится «Проведён» (журнал от системы)", async () => {
  const { store, port, deps, followed, at } = await setup();
  const doc = port.docs.get(11069);
  doc.processed = true;
  at(SENT_AT + MIN); // моложе 2 минут — не трогаем
  let s = await reconcileStockActs(deps);
  assert.equal(s.checked, 0);
  assert.equal(store.act.status, "pending");
  at(SENT_AT + 3 * MIN);
  s = await reconcileStockActs(deps);
  assert.equal(s.posted, 1);
  assert.equal(store.act.status, "posted");
  assert.equal(followed.length, 1);
  assert.equal(followed[0].source, "quickresto");
});

test("удалённый прямо в Quick Resto акт становится «Удалён»", async () => {
  const { store, port, deps, refreshed, at } = await setup();
  port.docs.get(11069).deleted = true;
  at(SENT_AT + 3 * MIN);
  const s = await reconcileStockActs(deps);
  assert.equal(s.deleted, 1);
  assert.equal(store.act.status, "deleted");
  assert.deepEqual(refreshed, [SCOPE], "журнал «Списаний» обновляется");
});

test("удалили один из двух документов — недостающий досылается", async () => {
  const { store, port, deps, at } = await setup({
    lines: [line({ id: "l1", product: 2798, quantity: 0.5, reason: 7 }), line({ id: "l2", product: 2799, quantity: 1, reason: 8 })],
  });
  port.docs.get(11070).deleted = true;
  at(SENT_AT + 3 * MIN);
  const s = await reconcileStockActs(deps);
  assert.equal(s.sent, 1);
  const live = store.act.docs.filter((d) => !d.deleted).map((d) => d.qrExternalId).sort();
  assert.deepEqual(live, [11069, 11071]);
  assert.equal(store.act.status, "pending");
  assert.equal(store.act.qrSyncedRevision, store.act.revision);
});

test("«Не отправлен» досылается не чаще раза в 10 минут", async () => {
  const { store, port, deps, sent, at } = await setup({}, { failPreinit: new Error("Quick Resto вернул ошибку 400: x") });
  assert.equal(sent.status, "send_failed");
  port.opts.failPreinit = null;
  at(SENT_AT + 5 * MIN);
  let s = await reconcileStockActs(deps);
  assert.equal(s.sent, 0);
  assert.equal(store.act.status, "send_failed");
  at(SENT_AT + 11 * MIN);
  s = await reconcileStockActs(deps);
  assert.equal(s.sent, 1);
  assert.equal(store.act.status, "pending");
});

test("после дедлайна тика новые акты не начинаются", async () => {
  const { deps, at } = await setup();
  at(SENT_AT + 3 * MIN);
  const s = await reconcileStockActs({ ...deps, deadline: SENT_AT });
  assert.equal(s.deferred, 1);
  assert.equal(s.checked, 0);
});

test("отклонённый акт: черновики Quick Resto убираются повтором", async () => {
  const { store, port, deps, at } = await setup();
  store.act.status = "rejected";
  at(SENT_AT + 11 * MIN);
  const s = await reconcileStockActs(deps);
  assert.equal(s.removed, 1);
  assert.equal(port.docs.get(11069).deleted, true);
  assert.ok(store.act.docs.every((d) => d.deleted));
});

test("I2: бюджет шага тика считается от начала шага, а не тика", async () => {
  const { stockActsStepDeadline, STOCK_ACTS_STEP_BUDGET_MS } = await import("./reconcile.ts");
  assert.equal(STOCK_ACTS_STEP_BUDGET_MS, 20_000);
  const stepStarted = SENT_AT + 55_000; // ответ тика пришёл почти через минуту
  assert.equal(stockActsStepDeadline(stepStarted), stepStarted + 20_000);
  assert.ok(stockActsStepDeadline(stepStarted) > stepStarted, "у шага остаётся время");
});

test("I3: отмена проведения прошла не везде — акт с ошибкой, сверка доводит статус до Quick Resto", async () => {
  const { postStockAct, unpostStockAct } = await import("./post.ts");
  const { fakeCommands, settleCancelling } = await import("./fakes.mts");
  const { store, port, deps, refreshed, at } = await setup({
    lines: [line({ id: "l1", product: 2798, quantity: 0.5, reason: 7 }), line({ id: "l2", product: 2799, quantity: 1, reason: 8 })],
  });
  const postDeps = { ...deps, commands: fakeCommands(store), sleep: async () => {} };
  assert.equal((await postStockAct(postDeps, store.act.id, store.act.revision)).ok, true);
  settleCancelling(port);
  port.opts.cancelReads = 0;
  port.opts.failUnprocess = new Set([11070]);
  const r = await unpostStockAct(postDeps, store.act.id);
  assert.equal(r.ok, false);
  assert.equal(port.docs.get(11069).processed, false, "первый документ уже не проведён");
  assert.equal(store.act.status, "posted");
  assert.equal(store.act.lastError, r.error, "несоответствие видно в карточке");

  // Вперемешку — акт остаётся с ошибкой.
  store.act.updatedAt = SENT_AT;
  at(SENT_AT + 3 * MIN);
  let s = await reconcileStockActs(deps);
  assert.equal(s.checked, 1);
  assert.equal(store.act.status, "posted");
  assert.notEqual(store.act.lastError, null);

  // Второй документ сняли с проведения в Quick Resto — сверка возвращает «Ждёт проведения».
  port.docs.get(11070).processed = false;
  port.docs.get(11070).processingState = "UNPROCESSED";
  at(SENT_AT + 9 * MIN);
  refreshed.length = 0;
  s = await reconcileStockActs(deps);
  assert.equal(s.unposted, 1);
  assert.equal(store.act.status, "pending");
  assert.equal(store.act.lastError, null);
  assert.deepEqual(refreshed, [SCOPE], "журнал «Списаний» больше не считает акт проведённым");
});

test("I3: отмена не прошла нигде — сверка снимает ошибку, акт остаётся «Проведён»", async () => {
  const { postStockAct, unpostStockAct } = await import("./post.ts");
  const { fakeCommands } = await import("./fakes.mts");
  const { store, port, deps, at } = await setup();
  const postDeps = { ...deps, commands: fakeCommands(store), sleep: async () => {} };
  await postStockAct(postDeps, store.act.id, store.act.revision);
  port.opts.failUnprocess = new Set([11069]);
  assert.equal((await unpostStockAct(postDeps, store.act.id)).ok, false);
  store.act.updatedAt = SENT_AT;
  at(SENT_AT + 3 * MIN);
  await reconcileStockActs(deps);
  assert.equal(store.act.status, "posted");
  assert.equal(store.act.lastError, null);
});

test("финальное ревью п. 2: прерванная правка (старый черновик удалён, новый не создан) — досылка, а не «Удалён»", async () => {
  const { store, port, deps, refreshed, at } = await setup();
  assert.equal(store.act.status, "pending");
  // Правка: ревизия выше записанной, черновик Quick Resto уже удалён, итог не записан.
  store.act.revision += 1;
  store.act.lines = [line({ id: "l1", product: 2798, quantity: 0.7, reason: 7 })];
  port.docs.get(11069).deleted = true;
  at(SENT_AT + 3 * MIN);
  const s = await reconcileStockActs(deps);
  assert.ok(!store.calls.some((c) => c.op === "markDeletedFromQr"), "акт не считается удалённым в Quick Resto");
  assert.equal(s.deleted, 0);
  assert.equal(s.sent, 1);
  assert.equal(store.act.status, "pending");
  assert.equal(store.act.qrSyncedRevision, store.act.revision);
  const live = store.act.docs.filter((d) => !d.deleted);
  assert.deepEqual(live.map((d) => d.qrExternalId), [11070]);
  assert.equal(port.docs.get(11070).invoiceItems[0].actualAmount, 0.7);
  assert.deepEqual(refreshed, []);
});

test("финальное ревью п. 1: сверка не трогает акт чужого заведения", async () => {
  const { store, port, deps, followed, at } = await setup();
  port.docs.get(11069).processed = true;
  at(SENT_AT + 3 * MIN);
  const s = await reconcileStockActs({ ...deps, scope: { accountId: "acc", venueId: "другое" } });
  assert.equal(s.checked, 0);
  assert.equal(s.posted, 0);
  assert.equal(store.act.status, "pending");
  assert.equal(followed.length, 0);
});

test("приготовление, проведённое прямо в Quick Resto, становится «Проведён»", async () => {
  const { store, port, deps, followed, sent, at } = await setup(
    { kind: "cooking", lines: makeCookingAct().lines },
    { cooking: true },
  );
  assert.equal(sent.status, "pending");
  port.docs.get(11069).processed = true;
  at(SENT_AT + 3 * MIN);
  const s = await reconcileStockActs(deps);
  assert.equal(s.posted, 1);
  assert.equal(store.act.status, "posted");
  assert.equal(followed.length, 0, "журнал «Списаний» после приготовления не обновляется");
});

test("приготовление с неразобранным расходом сверяется (чтение не ломается)", async () => {
  const { store, port, deps, at } = await setup(
    { kind: "cooking", lines: makeCookingAct().lines },
    { cooking: true, components: null },
  );
  port.docs.get(11069).deleted = true;
  at(SENT_AT + 3 * MIN);
  const s = await reconcileStockActs(deps);
  assert.equal(s.errors, 0);
  assert.equal(s.deleted, 1);
  assert.equal(store.act.status, "deleted");
});

test("финальное ревью II п. 12: приготовление, удалённое в Quick Resto, — журнал «Списаний» не трогается", async () => {
  const { store, port, deps, refreshed, at } = await setup(
    { kind: "cooking", lines: makeCookingAct().lines },
    { cooking: true, components: [] },
  );
  port.docs.get(11069).deleted = true;
  at(SENT_AT + 3 * MIN);
  const s = await reconcileStockActs(deps);
  assert.equal(s.deleted, 1);
  assert.equal(store.act.status, "deleted");
  assert.deepEqual(refreshed, []);
});
