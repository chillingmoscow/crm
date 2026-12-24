// Отметка оплаты накладной: порядок записи, неясный исход, чужая отметка.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakePort } from "./fakes.mts";
import { markSupplyPayment, missesAdesk, paidAtFor, paymentDateIssue, paymentOf, samePayment, settleSupplyPayment, STILL_CHECKING, UNPAID } from "./supply-payment.ts";

const TZ = "Europe/Moscow";
const NOW = Date.UTC(2026, 11, 24, 6, 15, 20); // 09:15 в Москве
const at = (date) => paidAtFor(date, TZ, NOW);
const wanted = (over = {}) => ({ paid: true, paidAt: at("2026-12-23"), accountId: 7, accountTitle: "Касса", ...over });

async function setup(opts = {}, doc = {}) {
  const port = fakePort({ supply: true, ...opts });
  const { id } = await port.create({ documentNumber: "УТ-17", invoiceDate: NOW });
  Object.assign(port.docs.get(id), { processed: true, ...doc });
  port.calls.length = 0;
  const log = [];
  const deps = {
    port,
    begin: async (w) => (log.push(["begin", w.paid]), "new"),
    finish: async (state, intent, own) => void log.push(["finish", state.paid, state.accountId, intent, own]),
    timezone: TZ,
    now: () => NOW,
    sleep: async () => {},
  };
  return { port, deps, log, target: { qrId: id, known: UNPAID, pending: null }, writes: () => port.calls.filter((c) => c.startsWith("payment")).length };
}

test("отметка: намерение до записи, своя копия — после повторного чтения", async () => {
  const { port, deps, log, target } = await setup();
  const r = await markSupplyPayment(deps, target, wanted());
  assert.deepEqual([r.state, r.paid.accountId, r.paid.paidAt], ["done", 7, wanted().paidAt]);
  assert.deepEqual(log, [["begin", true], ["finish", true, 7, "new", true]]);
  assert.deepEqual(port.calls, ["read:11069", `payment:11069:7:${wanted().paidAt}`, "read:11069"]);
});

test("снятие", async () => {
  const { deps, log, target, port } = await setup({}, { paid: true, paymentDate: at("2026-12-20"), transactionAccount: { id: 7, name: "Касса" } });
  const known = paymentOf(port.docs.get(11069));
  assert.equal((await markSupplyPayment(deps, { ...target, known }, UNPAID)).state, "done");
  assert.deepEqual(log, [["begin", false], ["finish", false, null, "new", true]]);
  assert.equal(port.docs.get(11069).transactionAccount, null);
});

test("Quick Resto записал и не ответил: отметка подтверждается чтением, вторая не ставится", async () => {
  const { deps, log, target, writes } = await setup({ payment: "silent" });
  assert.equal((await markSupplyPayment(deps, target, wanted())).state, "done");
  assert.deepEqual(log.at(-1), ["finish", true, 7, "new", true]);
  assert.equal((await markSupplyPayment(deps, { ...target, known: wanted() }, wanted())).state, "done");
  assert.equal(writes(), 1);
});

test("ответа нет и отметки не видно: «Проверяем», намерение остаётся", async () => {
  const { deps, log, target, port } = await setup({ payment: "lost" });
  assert.equal((await markSupplyPayment(deps, target, wanted())).state, "checking");
  assert.deepEqual(log, [["begin", true]]);

  const pending = { ...wanted(), id: "old", at: NOW - 30_000 };
  assert.equal((await settleSupplyPayment(deps, { ...target, pending })).state, "checking", "запрос ещё может дойти");
  await assert.rejects(markSupplyPayment(deps, { ...target, pending }, UNPAID), new RegExp(STILL_CHECKING));
  assert.equal(log.length, 1);

  assert.equal((await settleSupplyPayment(deps, { ...target, pending: { ...pending, at: NOW - 3 * 60_000 } })).state, "done");
  assert.deepEqual(log.at(-1), ["finish", false, null, "old", false], "не дошёл: намерение снято");

  Object.assign(port.docs.get(11069), { paid: true, paymentDate: pending.paidAt, transactionAccount: { id: 7 } });
  const late = await settleSupplyPayment(deps, { ...target, pending });
  assert.equal(late.paid.accountTitle, "Касса", "название — из намерения, если Quick Resto его не отдал");
  assert.deepEqual(log.at(-1), ["finish", true, 7, "old", true], "дошёл позже: это наша отметка");
});

test("после записи не читается: «Проверяем», а не ошибка", async () => {
  const { deps, target, port } = await setup();
  const read = port.read;
  let n = 0;
  port.read = (id) => (++n > 1 ? Promise.reject(new Error("fetch failed")) : read(id));
  assert.equal((await markSupplyPayment(deps, target, wanted())).state, "checking");
});

test("отказ Quick Resto снимает намерение, ответ без записи — тоже", async () => {
  const refused = await setup({ failPayment: new Error("Quick Resto вернул ошибку 400: нельзя") });
  await assert.rejects(markSupplyPayment(refused.deps, refused.target, wanted()), /нельзя/);
  assert.deepEqual(refused.log, [["begin", true], ["finish", false, null, "new", false]]);
  assert.equal(refused.port.calls.at(-1), "read:11069", "и после отказа состояние берём из чтения");
  const noop = await setup({ payment: "noop" });
  await assert.rejects(markSupplyPayment(noop.deps, noop.target, wanted()), /не записал отметку/);
  assert.deepEqual(noop.log.at(-1), ["finish", false, null, "new", false]);
});

test("отказ, а накладную тем временем отметили в Quick Resto: записываем то, что там", async () => {
  const { deps, log, target, port } = await setup();
  port.setPayment = async () => {
    Object.assign(port.docs.get(11069), { paid: true, paymentDate: at("2026-12-22"), transactionAccount: { id: 9 } });
    throw new Error("Quick Resto вернул ошибку 409: документ изменён");
  };
  await assert.rejects(markSupplyPayment(deps, target, wanted()), /документ изменён/);
  assert.deepEqual(log.at(-1), ["finish", true, 9, "new", false]);
});

test("отказ, и перечитать не вышло: причина в ошибке, намерение остаётся", async () => {
  const { deps, log, target, port } = await setup({ failPayment: new Error("Quick Resto вернул ошибку 400: нельзя") });
  const read = port.read;
  let n = 0;
  port.read = (id) => (++n > 1 ? Promise.reject(new Error("terminated")) : read(id));
  await assert.rejects(markSupplyPayment(deps, target, wanted()), /нельзя/);
  assert.deepEqual(log, [["begin", true]]);
});

test("ответ оборвался на полуслове: это неясный исход, а не отказ", async () => {
  for (const message of ["terminated", "This operation was aborted", "Quick Resto вернул ошибку 500: сбой"]) {
    const { deps, log, target } = await setup({ failPayment: new Error(message) });
    const r = await markSupplyPayment(deps, target, wanted());
    assert.equal(r.state, "checking", message);
    assert.match(r.reason, /не ответил вовремя|ошибку 500/);
    assert.deepEqual(log, [["begin", true]]);
  }
});

test("Quick Resto вернул другой счёт без названия: чужое название не подставляем", async () => {
  const { deps, target, port } = await setup({}, { paid: true, paymentDate: at("2026-12-20"), transactionAccount: { id: 9 } });
  const pending = { ...wanted(), id: "old", at: NOW - 3 * 60_000 };
  assert.equal((await settleSupplyPayment(deps, { ...target, pending })).paid.accountTitle, null);
  assert.equal(port.calls.length, 1);
});

test("накладную уже отметили в Quick Resto другим счётом: чужое не перезаписываем, но показываем", async () => {
  const { deps, log, target, writes } = await setup({}, { paid: true, paymentDate: at("2026-12-20"), transactionAccount: { id: 9, name: "Банк" } });
  await assert.rejects(markSupplyPayment(deps, target, wanted()), /уже отметили оплаченной в Quick Resto: 20 декабря, Банк/);
  assert.equal(writes(), 0);
  assert.deepEqual(log, [["finish", true, 9, null, false]]);
});

test("удалённая и непроведённая — отказ до записи", async () => {
  for (const [doc, text] of [[{ deleted: true }, /больше нет/], [{ processed: false }, /не проведена/]]) {
    const { deps, log, target } = await setup({}, doc);
    await assert.rejects(markSupplyPayment(deps, target, wanted()), text);
    assert.deepEqual(log, []);
  }
});

test("нет права: Quick Resto не трогаем", async () => {
  const { deps, target, writes } = await setup();
  deps.begin = async () => {
    throw new Error("Нет права отмечать оплату накладных");
  };
  await assert.rejects(markSupplyPayment(deps, target, wanted()), /Нет права/);
  assert.equal(writes(), 0);
});

test("дата оплаты: полдень, утром — сейчас, ночью — день заведения", () => {
  assert.equal(at("2026-12-23"), Date.UTC(2026, 11, 23, 9));
  assert.equal(at("2026-12-24"), Date.UTC(2026, 11, 24, 6, 15), "не в будущем");
  assert.equal(at("2026-12-25"), null);
  const night = Date.UTC(2026, 11, 24, 21, 30, 10); // 25-е, 00:30 в Москве
  assert.equal(paidAtFor("2026-12-25", TZ, night), Date.UTC(2026, 11, 24, 21, 30));
  assert.equal(paymentDateIssue("2026-12-25", "2026-12-24"), "Дата оплаты ещё не наступила");
  assert.equal(paymentDateIssue("2025-12-01", "2026-12-24"), "Дата оплаты — не раньше чем год назад");
  assert.equal(paymentDateIssue("", "2026-12-24"), "Укажите дату оплаты");
  assert.equal(paymentDateIssue("2026-12-24", "2026-12-24"), null);
  assert.deepEqual([missesAdesk("2026-12-18", "2026-12-24"), missesAdesk("2026-12-17", "2026-12-24")], [false, true]);
});

test("та же оплата — счёт и день, минуты не важны", () => {
  assert.ok(samePayment(wanted(), wanted({ paidAt: wanted().paidAt + 60_000 }), TZ));
  assert.ok(!samePayment(wanted(), wanted({ accountId: 8 }), TZ));
  assert.ok(!samePayment(wanted(), wanted({ paidAt: at("2026-12-22") }), TZ));
});
