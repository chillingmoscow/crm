import { test } from "node:test";
import assert from "node:assert/strict";
import { sendStockAct } from "./send.ts";
import { reconcileStockActs } from "./reconcile.ts";
import { fakePort, fakeReconcileStore, fakeStore, line, makeAct, uniqueActId } from "./fakes.mts";

const SENT_AT = Date.UTC(2026, 11, 19, 20, 0, 30);
const MIN = 60_000;

async function setup(actOver = {}, portOpts = {}) {
  const store = fakeReconcileStore(fakeStore(makeAct({ id: uniqueActId(), ...actOver })));
  const port = fakePort(portOpts);
  const followed = [];
  let now = SENT_AT;
  const deps = {
    db: store,
    port,
    now: () => now,
    followUp: {
      async afterPosted(info) {
        followed.push(info);
        return null;
      },
    },
  };
  const sent = await sendStockAct(deps, store.act.id);
  store.act.updatedAt = SENT_AT;
  return { store, port, deps, followed, sent, at: (ms) => (now = ms) };
}

test("проведённый прямо в Quick Resto акт становится «Проведён» (журнал от системы)", async () => {
  const { store, port, deps, followed, at } = await setup();
  const doc = port.docs.get(11069);
  doc.processed = true;
  at(SENT_AT + MIN); // моложе 2 минут — не трогаем
  let s = await reconcileStockActs(deps, "ven");
  assert.equal(s.checked, 0);
  assert.equal(store.act.status, "pending");
  at(SENT_AT + 3 * MIN);
  s = await reconcileStockActs(deps, "ven");
  assert.equal(s.posted, 1);
  assert.equal(store.act.status, "posted");
  assert.equal(followed.length, 1);
  assert.equal(followed[0].source, "quickresto");
});

test("удалённый прямо в Quick Resto акт становится «Удалён»", async () => {
  const { store, port, deps, at } = await setup();
  port.docs.get(11069).deleted = true;
  at(SENT_AT + 3 * MIN);
  const s = await reconcileStockActs(deps, "ven");
  assert.equal(s.deleted, 1);
  assert.equal(store.act.status, "deleted");
});

test("удалили один из двух документов — недостающий досылается", async () => {
  const { store, port, deps, at } = await setup({
    lines: [line({ id: "l1", product: 2798, quantity: 0.5, reason: 7 }), line({ id: "l2", product: 2799, quantity: 1, reason: 8 })],
  });
  port.docs.get(11070).deleted = true;
  at(SENT_AT + 3 * MIN);
  const s = await reconcileStockActs(deps, "ven");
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
  let s = await reconcileStockActs(deps, "ven");
  assert.equal(s.sent, 0);
  assert.equal(store.act.status, "send_failed");
  at(SENT_AT + 11 * MIN);
  s = await reconcileStockActs(deps, "ven");
  assert.equal(s.sent, 1);
  assert.equal(store.act.status, "pending");
});

test("после дедлайна тика новые акты не начинаются", async () => {
  const { deps, at } = await setup();
  at(SENT_AT + 3 * MIN);
  const s = await reconcileStockActs({ ...deps, deadline: SENT_AT }, "ven");
  assert.equal(s.deferred, 1);
  assert.equal(s.checked, 0);
});

test("отклонённый акт: черновики Quick Resto убираются повтором", async () => {
  const { store, port, deps, at } = await setup();
  store.act.status = "rejected";
  at(SENT_AT + 11 * MIN);
  const s = await reconcileStockActs(deps, "ven");
  assert.equal(s.removed, 1);
  assert.equal(port.docs.get(11069).deleted, true);
  assert.ok(store.act.docs.every((d) => d.deleted));
});
