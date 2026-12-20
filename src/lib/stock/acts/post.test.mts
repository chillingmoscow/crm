import { test } from "node:test";
import assert from "node:assert/strict";
import { sendStockAct } from "./send.ts";
import { postStockAct, unpostStockAct, employeeShortName } from "./post.ts";
import { SCOPE, fakeCommands, fakePort, fakeStore, line, makeAct, settleCancelling } from "./fakes.mts";

const NOW = Date.UTC(2026, 11, 19, 20, 0, 30);

/** Отправленный акт, готовый к проведению. */
async function sentAct(actOver = {}, portOpts = {}, employees = new Map()) {
  const store = fakeStore(makeAct(actOver), employees);
  const port = fakePort(portOpts);
  const followed = [];
  const refreshed = [];
  const commands = fakeCommands(store);
  const deps = {
    db: store,
    port,
    commands,
    now: () => NOW,
    scope: SCOPE,
    sleep: async () => {},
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
  assert.equal(sent.status, "pending");
  return { store, port, commands, deps, followed, refreshed };
}

test("Quick Resto не провёл акт (processed:false после process) — ok:false, акт остаётся в проведении", async () => {
  const { store, port, commands, deps, followed } = await sentAct({}, { processNoop: true });
  const r = await postStockAct(deps, store.act.id, store.act.revision);
  assert.equal(r.ok, false);
  assert.match(r.error, /не провёл/);
  assert.equal(store.act.status, "posting");
  assert.equal(store.act.lastError, r.error);
  assert.equal(store.act.docs[0].processed, false);
  assert.ok(!commands.calls.includes("markPosted"));
  assert.equal(followed.length, 0);
  assert.ok(port.calls.includes("process:11069"));
});

test("«Один сотрудник» со связкой Quick Resto — корреспондент меняется до проведения", async () => {
  const employees = new Map([["emp-1", { quickrestoId: 45, name: "Sheerly Bot" }]]);
  const { store, port, deps, followed } = await sentAct(
    { payerPool: "personal", payerKey: "emp-1" },
    {},
    employees,
  );
  const r = await postStockAct(deps, store.act.id, store.act.revision);
  assert.deepEqual(r, { ok: true, shortages: [], notice: null });
  const customer = port.calls.findIndex((c) => c.startsWith("customer:11069:45"));
  const processed = port.calls.indexOf("process:11069");
  assert.ok(customer >= 0, "updateCustomer вызван");
  assert.ok(customer < processed, "updateCustomer до process");
  assert.ok(port.calls.includes("customer:11069:45:Bot S."));
  assert.equal(store.act.status, "posted");
  assert.equal(followed.length, 1);
  assert.deepEqual(followed[0].qrExternalIds, [11069]);
  assert.equal(followed[0].payerPool, "personal");
});

test("«Один сотрудник» без связки Quick Resto — без смены корреспондента, проведение идёт", async () => {
  const employees = new Map([["emp-1", { quickrestoId: null, name: "Иван Петров" }]]);
  const { store, port, deps } = await sentAct({ payerPool: "personal", payerKey: "emp-1" }, {}, employees);
  const r = await postStockAct(deps, store.act.id, store.act.revision);
  assert.equal(r.ok, true);
  assert.ok(!port.calls.some((c) => c.startsWith("customer:")));
  assert.ok(port.calls.includes("process:11069"));
  assert.equal(store.act.status, "posted");
});

test("недостаток остатка — в shortages «было → станет», проведение не блокируется", async () => {
  const { store, deps } = await sentAct(
    { lines: [line({ id: "l1", product: 2798, quantity: 0.5, name: "Табак Darkside" }), line({ id: "l2", product: 2799, quantity: 1 })] },
    { stock: { 2798: 0.2, 2799: 5 } },
  );
  const r = await postStockAct(deps, store.act.id, store.act.revision);
  assert.equal(r.ok, true);
  assert.deepEqual(r.shortages, [{ name: "Табак Darkside", before: 0.2, after: -0.3 }]);
  assert.equal(store.act.status, "posted");
});

test("частичный сбой: проведённый документ помечен, повтор продолжает с непроведённого", async () => {
  const { store, port, deps } = await sentAct(
    {
      lines: [
        line({ id: "l1", product: 2798, quantity: 0.5, reason: 7 }),
        line({ id: "l2", product: 2799, quantity: 1, reason: 8 }),
      ],
    },
    { failProcess: new Set([11070]) },
  );
  const first = await postStockAct(deps, store.act.id, store.act.revision);
  assert.equal(first.ok, false);
  assert.equal(store.act.status, "posting");
  const byExt = new Map(store.act.docs.map((d) => [d.qrExternalId, d]));
  assert.equal(byExt.get(11069).processed, true);
  assert.equal(byExt.get(11070).processed, false);

  port.opts.failProcess = new Set();
  const retry = await postStockAct(deps, store.act.id, store.act.revision);
  assert.equal(retry.ok, true);
  assert.equal(port.calls.filter((c) => c === "process:11069").length, 1, "проведённый повторно не проводится");
  assert.equal(port.calls.filter((c) => c === "process:11070").length, 2);
  assert.equal(store.act.status, "posted");
});

test("неотправленная правка — проведение отказывает до Quick Resto", async () => {
  const { store, port, deps } = await sentAct();
  store.act.revision = 2; // правка ещё не синхронизирована
  const before = port.calls.length;
  const r = await postStockAct(deps, store.act.id, 2);
  assert.equal(r.ok, false);
  assert.match(r.error, /Правка ещё не дошла/);
  assert.equal(port.calls.length, before);
});

test("отмена проведения ждёт UNPROCESSED и возвращает акт в «Ждёт проведения»", async () => {
  const { store, port, commands, deps } = await sentAct();
  await postStockAct(deps, store.act.id, store.act.revision);
  assert.equal(store.act.status, "posted");
  settleCancelling(port);
  port.opts.cancelReads = 2;
  const r = await unpostStockAct(deps, store.act.id);
  assert.deepEqual(r, { ok: true });
  assert.ok(port.calls.includes("unprocess:11069"));
  assert.equal(port.docs.get(11069).processingState, "UNPROCESSED");
  assert.ok(commands.calls.includes("markUnposted"));
  assert.equal(store.act.status, "pending");
});

test("отмена проведения, которая не доходит до UNPROCESSED, — ошибка, статус не меняется", async () => {
  const { store, port, commands, deps } = await sentAct();
  await postStockAct(deps, store.act.id, store.act.revision);
  settleCancelling(port);
  port.opts.cancelReads = 100;
  const r = await unpostStockAct(deps, store.act.id);
  assert.equal(r.ok, false);
  assert.ok(!commands.calls.includes("markUnposted"));
  assert.equal(store.act.status, "posted");
});

test("короткое имя сотрудника для Quick Resto", () => {
  assert.equal(employeeShortName("Sheerly Bot"), "Bot S.");
  assert.equal(employeeShortName("  Иван   Петров "), "Петров И.");
  assert.equal(employeeShortName("Анна"), "Анна");
});

test("I4: плательщик сменился с «Один сотрудник» — перед проведением документ снова «Особый» с причиной", async () => {
  const employees = new Map([["emp-1", { quickrestoId: 45, name: "Sheerly Bot" }]]);
  const { store, port, deps } = await sentAct({ payerPool: "personal", payerKey: "emp-1" }, {}, employees);
  await postStockAct(deps, store.act.id, store.act.revision);
  assert.equal(port.docs.get(11069).customerType, "EMPLOYEE");
  settleCancelling(port);
  port.opts.cancelReads = 0;
  assert.deepEqual(await unpostStockAct(deps, store.act.id), { ok: true });

  store.act.payerPool = "excluded";
  store.act.payerKey = null;
  const r = await postStockAct(deps, store.act.id, store.act.revision);
  assert.equal(r.ok, true);
  const special = port.calls.lastIndexOf("special:11069:7");
  const processed = port.calls.lastIndexOf("process:11069");
  assert.ok(special >= 0 && special < processed, "«Особый» до проведения");
  const doc = port.docs.get(11069);
  assert.equal(doc.customerType, "SPECIAL");
  assert.equal(doc.operator, null);
  assert.equal(doc.discardReason.id, 7);
  assert.equal(doc.customerName, "Прочее");
});

test("I4: «Особый» документ при плательщике не-сотруднике не переписывается", async () => {
  const { store, port, deps } = await sentAct({ payerPool: "shared" });
  await postStockAct(deps, store.act.id, store.act.revision);
  assert.ok(!port.calls.some((c) => c.startsWith("special:") || c.startsWith("customer:")));
});

test("финальное ревью п. 1: отмена проведения акта другого заведения — отказ до Quick Resto", async () => {
  const { store, port, deps } = await sentAct();
  assert.equal((await postStockAct(deps, store.act.id, store.act.revision)).ok, true);
  port.calls.length = 0;
  const foreign = { ...deps, scope: { accountId: "acc", venueId: "другое" } };
  const r = await unpostStockAct(foreign, store.act.id);
  assert.deepEqual(r, { ok: false, error: "Акт не найден" });
  assert.deepEqual(port.calls, [], "Quick Resto не вызывается");
  assert.equal(store.act.status, "posted");
  const otherAccount = { ...deps, scope: { accountId: "чужой", venueId: "ven" } };
  assert.deepEqual(await unpostStockAct(otherAccount, store.act.id), { ok: false, error: "Акт не найден" });
  assert.deepEqual(port.calls, []);
});

test("финальное ревью п. 1: проведение акта другого заведения — отказ до команды и Quick Resto", async () => {
  const { store, port, commands, deps } = await sentAct();
  port.calls.length = 0;
  const r = await postStockAct({ ...deps, scope: { accountId: "acc", venueId: "другое" } }, store.act.id, store.act.revision);
  assert.deepEqual(r, { ok: false, error: "Акт не найден" });
  assert.ok(!commands.calls.includes("markPosting"));
  assert.deepEqual(port.calls, []);
  assert.equal(store.act.status, "pending");
});

test("финальное ревью п. 4: после отмены проведения журнал «Списаний» обновляется", async () => {
  const { store, port, deps, refreshed } = await sentAct();
  settleCancelling(port);
  assert.equal((await postStockAct(deps, store.act.id, store.act.revision)).ok, true);
  assert.deepEqual(refreshed, []);
  assert.deepEqual(await unpostStockAct(deps, store.act.id), { ok: true });
  assert.equal(store.act.status, "pending");
  assert.deepEqual(refreshed, [SCOPE]);
});

test("финальное ревью п. 4: сбой обновления журнала не ломает отмену проведения", async () => {
  const { store, port, deps } = await sentAct();
  settleCancelling(port);
  await postStockAct(deps, store.act.id, store.act.revision);
  const failing = {
    ...deps,
    followUp: {
      ...deps.followUp,
      async refreshJournal() {
        throw new Error("Supabase недоступен");
      },
    },
  };
  assert.deepEqual(await unpostStockAct(failing, store.act.id), { ok: true });
  assert.equal(store.act.status, "pending");
});

test("финальное ревью п. 11: плательщик записывается только вместе с началом проведения", async () => {
  const employees = new Map([["emp-1", { quickrestoId: 45, name: "Sheerly Bot" }]]);
  const { store, port, deps } = await sentAct({}, {}, employees);
  const stale = await postStockAct(deps, store.act.id, store.act.revision - 1, { pool: "personal", key: "emp-1" });
  assert.equal(stale.ok, false);
  assert.match(stale.error, /Акт изменили/);
  assert.equal(store.act.payerPool, null, "отказ в проведении не меняет плательщика");
  assert.ok(!port.calls.some((c) => c.startsWith("process:")));

  const r = await postStockAct(deps, store.act.id, store.act.revision, { pool: "personal", key: "emp-1" });
  assert.equal(r.ok, true);
  assert.equal(store.act.payerPool, "personal");
  assert.equal(store.act.payerKey, "emp-1");
  assert.ok(port.calls.includes("customer:11069:45:Bot S."), "выбранный при проведении сотрудник уходит в Quick Resto");
});
