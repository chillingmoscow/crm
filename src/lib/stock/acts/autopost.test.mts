import { test } from "node:test";
import assert from "node:assert/strict";
import { autopostStockAct, sendAndPostStockAct } from "./autopost.ts";
import { unpostStockAct } from "./post.ts";
import { reconcileStockActs } from "./reconcile.ts";
import { removeStockActDrafts, sendStockAct, syncStockActEdits } from "./send.ts";
import { SCOPE, fakeCommands, fakePort, fakeReconcileStore, fakeStore, makeProcessingAct, portFor, uniqueActId } from "./fakes.mts";

const SENT_AT = Date.UTC(2026, 11, 19, 20, 0, 30);
const MIN = 60_000;

function setup(actOver = {}, portOpts = {}) {
  const store = fakeReconcileStore(fakeStore(makeProcessingAct({ id: uniqueActId(), updatedAt: SENT_AT, ...actOver })));
  const port = fakePort({ processing: true, ...portOpts });
  const commands = fakeCommands(store);
  let now = SENT_AT;
  const deps = {
    db: store, portFor: portFor(port, "processing"), commands, autopost: commands,
    now: () => now, scope: SCOPE, sleep: async () => {},
    followUp: {
      async afterPosted() { throw new Error("журнала списаний у переработки нет"); },
      async refreshJournal() { throw new Error("журнала списаний у переработки нет"); },
    },
  };
  return { store, act: store.act, port, deps, at: (ms) => (now = ms) };
}
const live = (port) => [...port.docs.values()].filter((d) => !d.deleted);
const rows = (doc) => doc.invoiceItems.map((i) => [i.className.split(".").at(-1), i.product.id, i.actualAmount]);

test("категория — отдельный «АП»: ушедшее и результат, склады 16 → 2, акт сразу проведён", async () => {
  const { act, port, deps } = setup({ comment: "перенос" });
  const r = await sendAndPostStockAct(deps, act.id);
  assert.equal(r.sent.status, "pending");
  assert.equal(r.posted?.ok, true);
  assert.equal(act.status, "posted");
  const [std, prem] = live(port);
  assert.equal(live(port).length, 2);
  assert.equal(std.comment, `[Стандарт] перенос (Sheerly ${act.id.slice(0, 8)})`);
  assert.equal(prem.comment, `[Премиум] перенос (Sheerly ${act.id.slice(0, 8)})`);
  assert.deepEqual([std.fromStore.id, std.store.id, std.store.title], [16, 2, "Кальяны / Зал"]);
  assert.deepEqual(rows(std), [["ProcessingComponent", 2376, 0.2], ["ProcessingComponent", 2248, 0.4], ["ProcessingInvoiceItem", 417, 0.6]]);
  assert.deepEqual(rows(prem), [["ProcessingComponent", 2841, 0.08], ["ProcessingInvoiceItem", 420, 0.08]]);
  assert.ok(live(port).every((d) => d.processed));
  assert.deepEqual(act.docs.map((d) => [d.groupKey, d.qrNumber]), [["Стандарт", "АП1168"], ["Премиум", "АП1169"]]);
  assert.equal(port.bodies.filter((b) => b.body.percentCostPriceSum === 100).length, 2);
});

test("нехватка считается по ушедшему, а не по результату", async () => {
  const { act, deps } = setup({}, { stock: { 2376: 0.05, 417: 0 } });
  const { posted } = await sendAndPostStockAct(deps, act.id);
  assert.ok(posted?.ok);
  assert.deepEqual(posted.shortages.map((s) => s.name), ["Стандарт 2376"]);
});

test("таймаут после создания: повтор узнаёт документ своей категории и не создаёт дубль", async () => {
  const { act, port, deps } = setup({}, { timeoutAfterCreate: true });
  assert.equal((await sendAndPostStockAct(deps, act.id)).posted, null, "неотправленный акт не проводится");
  assert.equal(act.status, "send_unknown");
  const r = await sendAndPostStockAct(deps, act.id);
  assert.ok(r.posted?.ok);
  assert.equal(live(port).length, 2);
  assert.deepEqual(live(port).map((d) => rows(d).length).sort(), [2, 3]);
});

test("правка: исчезнувшая категория убирается, изменённая пересоздаётся, прежняя не трогается", async () => {
  const { act, port, deps } = setup();
  await sendStockAct(deps, act.id);
  const before = live(port).map((d) => d.id);
  act.lines = act.lines.filter((l) => l.groupKey === "Стандарт");
  act.revision += 1;
  await syncStockActEdits(deps, act.id);
  assert.deepEqual(live(port).map((d) => d.id), [before[0]]);
  act.lines.find((l) => l.role === "in").storeExternalId = 3;
  act.stores.set(3, "Кальяны / Склад");
  act.revision += 1;
  await syncStockActEdits(deps, act.id);
  assert.equal(live(port).length, 1);
  assert.notEqual(live(port)[0].id, before[0], "сменился склад «куда» — документ новый");
  assert.equal(live(port)[0].store.id, 3);
});

test("после отмены проведения акт сам не проводится — ни кнопкой отправки, ни тиком", async () => {
  const { act, port, deps, at } = setup();
  await sendAndPostStockAct(deps, act.id);
  assert.deepEqual(await unpostStockAct(deps, act.id), { ok: true });
  act.autoPost = false; // метку снимает триггер базы (533)
  assert.equal(act.status, "pending");
  assert.equal(await autopostStockAct(deps, act.id), null);
  at(SENT_AT + 60 * MIN);
  await reconcileStockActs(deps);
  assert.equal(act.status, "pending");
  assert.ok(live(port).every((d) => !d.processed));
});

test("тик доводит прерванное: дошедший акт — через 2 минуты, прерванное проведение — через 10", async () => {
  const { act, port, deps, at } = setup();
  await sendStockAct(deps, act.id);
  at(SENT_AT + MIN);
  await reconcileStockActs(deps);
  assert.equal(act.status, "pending", "форма ещё может провести его сама");
  const second = act.docs[1].qrExternalId;
  port.opts.failProcess = new Set([second]);
  at(SENT_AT + 3 * MIN);
  await reconcileStockActs(deps);
  assert.equal(act.status, "posting");
  assert.ok(act.lastError);
  port.opts.failProcess = null;
  act.updatedAt = SENT_AT + 3 * MIN;
  at(SENT_AT + 9 * MIN);
  await reconcileStockActs(deps);
  assert.equal(act.status, "posting");
  at(SENT_AT + 14 * MIN);
  const s = await reconcileStockActs(deps);
  assert.equal(act.status, "posted");
  assert.equal(s.posted, 1);
  assert.equal(port.calls.filter((c) => c === `process:${act.docs[0].qrExternalId}`).length, 1, "проведённый второй раз не проводим");
});

test("тик отправляет «сохранён» и сразу проводит", async () => {
  const { act, deps, at } = setup();
  at(SENT_AT + 3 * MIN);
  const s = await reconcileStockActs(deps);
  assert.equal(act.status, "posted");
  assert.deepEqual([s.sent, s.posted], [1, 1]);
});

test("документ без результата в Quick Resto не проводится", async () => {
  const { act, port, deps } = setup();
  await sendStockAct(deps, act.id);
  live(port)[0].invoiceItems.pop();
  const r = await autopostStockAct(deps, act.id);
  assert.equal(r?.ok, false);
  assert.match(act.lastError, /неполный/);
  assert.equal(port.calls.some((c) => c.startsWith("process:")), false);
});

test("удалённый акт: черновики обеих категорий убираются, журнал списаний не трогаем", async () => {
  const { act, port, deps } = setup();
  await sendStockAct(deps, act.id);
  act.status = "deleted";
  assert.deepEqual(await removeStockActDrafts(deps, act.id), { ok: true });
  assert.equal(live(port).length, 0);
});

test("отмена «Проводится» сорвалась на полпути: тик акт не проводит, повтор человека доводит до конца", async () => {
  const { act, port, deps, at } = setup();
  await sendStockAct(deps, act.id);
  const [first, second] = act.docs.map((d) => d.qrExternalId);
  port.opts.failProcess = new Set([second]);
  await autopostStockAct(deps, act.id);
  assert.equal(act.status, "posting");
  // Отмена: первый документ распровели, второй не прочитался.
  const read = port.read;
  port.read = async (id) => {
    if (id === second) throw new Error("Quick Resto request timed out after 20s");
    return read(id);
  };
  assert.equal((await unpostStockAct(deps, act.id)).ok, false);
  assert.equal(act.autoPost, false);
  assert.deepEqual(act.docs.map((d) => d.processed), [false, false]);
  port.read = read;
  port.opts.failProcess = null;
  at(SENT_AT + 60 * MIN);
  await reconcileStockActs(deps);
  assert.equal(act.status, "posting", "человек отменял — сам акт не проводится");
  assert.equal(port.docs.get(first).processed, false);
  assert.deepEqual(await unpostStockAct(deps, act.id), { ok: true });
  assert.equal(act.status, "pending");
});
