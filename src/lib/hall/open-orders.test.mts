import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cashierCaption,
  cashierSeatQuestion,
  openOrdersReadAllowed,
  cashierText,
  openOrdersOutcome,
  parseOpenOrdersTargets,
  createOpenOrdersGate,
  OPEN_ORDERS_MIN_GAP_MS,
  runFirstOpenOrdersPoll,
  runSecondOpenOrdersPoll,
  ordersDownText,
  OPEN_ORDERS_EMPTY_SLOW_MS,
  OPEN_ORDERS_SLOW_MS,
  ORDERS_DOWN_QUIET_MS,
  parseOpenOrders,
  tableOrders,
  trustOpenOrders,
} from "./open-orders.ts";

const sample = {
  id: 901,
  identifierForClient: "ABC123",
  openTime: "2026-12-01T14:42:00Z",
  tableOrderTotalMinusPayment: 3690,
  openGuestCount: 1,
  table: { id: 12, title: "8", deleted: false },
  currentWaiter: { id: 1, title: "Лена" },
  tableScheme: { id: 1, title: "Зал" },
};

test("parseOpenOrders maps a Quick Resto row", () => {
  assert.deepEqual(parseOpenOrders([sample]), [
    { orderId: 901, qrTableId: 12, openedAt: "2026-12-01T14:42:00.000Z", total: 3690, guests: 1, waiter: "Лена", number: "ABC123" },
  ]);
});

test("parseOpenOrders skips rows without a table, on a deleted table, without id or open time", () => {
  const rows = [
    { ...sample, table: undefined },
    { ...sample, table: null },
    { ...sample, table: { id: 12, title: "8", deleted: true } },
    { ...sample, table: { title: "8" } },
    { ...sample, id: undefined },
    { ...sample, openTime: undefined },
    { ...sample, openTime: "не время" },
    "мусор",
    null,
  ];
  assert.deepEqual(parseOpenOrders(rows), []);
});

test("parseOpenOrders: not an array — null (answer not understood)", () => {
  assert.equal(parseOpenOrders({}), null);
  assert.equal(parseOpenOrders(null), null);
  assert.equal(parseOpenOrders("[]"), null);
});

test("parseOpenOrders: missing money, guests, waiter fall back to 0 / null", () => {
  const [o] = parseOpenOrders([{ id: 5, openTime: "2026-12-01T10:00:00Z", table: { id: 3 } }])!;
  assert.deepEqual(o, { orderId: 5, qrTableId: 3, openedAt: "2026-12-01T10:00:00.000Z", total: 0, guests: 0, waiter: null, number: null });
});

test("trustOpenOrders: slow or empty after a long wait is not trusted", () => {
  assert.equal(OPEN_ORDERS_SLOW_MS, 10_000);
  assert.equal(OPEN_ORDERS_EMPTY_SLOW_MS, 3_000);
  assert.equal(trustOpenOrders({ elapsedMs: 15000, count: 3 }), false);
  assert.equal(trustOpenOrders({ elapsedMs: 4000, count: 0 }), false);
  assert.equal(trustOpenOrders({ elapsedMs: 1200, count: 0 }), true);
  assert.equal(trustOpenOrders({ elapsedMs: 4000, count: 2 }), true);
  assert.equal(trustOpenOrders({ elapsedMs: 10_000, count: 2 }), true);
  assert.equal(trustOpenOrders({ elapsedMs: 10_001, count: 2 }), false);
});

test("cashierText", () => {
  const text = cashierText({ total: 3690, guests: 1, openedAt: "2026-12-01T14:42:00Z" }, "Europe/Moscow");
  assert.equal(text.replace(/ /g, " "), "Занят по кассе · 3 690 ₽ · 1 гость · с 17:42");
  const many = cashierText({ total: 12500.4, guests: 5, openedAt: "2026-12-01T21:05:00Z" }, "Europe/Moscow");
  assert.equal(many.replace(/ /g, " "), "Занят по кассе · 12 500 ₽ · 5 гостей · с 00:05");
  // Гостей на кассе не указали — без числа гостей.
  const none = cashierText({ total: 0, guests: 0, openedAt: "2026-12-01T14:42:00Z" }, "Europe/Moscow");
  assert.equal(none.replace(/ /g, " "), "Занят по кассе · 0 ₽ · с 17:42");
});

test("ordersDownText: quiet for the first 3 minutes of failures", () => {
  assert.equal(ORDERS_DOWN_QUIET_MS, 180_000);
  const since = "2026-12-01T14:40:00Z";
  assert.equal(ordersDownText(null, new Date("2026-12-01T14:45:00Z"), "Europe/Moscow"), null);
  assert.equal(ordersDownText(since, new Date("2026-12-01T14:42:00Z"), "Europe/Moscow"), null);
  assert.equal(ordersDownText(since, new Date("2026-12-01T14:45:00Z"), "Europe/Moscow"), "касса не отвечает с 17:40");
});

test("tableOrders: one entry per table, several orders — sum, a check per guest and the earliest", () => {
  const m = tableOrders([
    { tableId: "a", orderId: 2, openedAt: "2026-12-01T15:00:00Z", openedMin: 1080, total: 500, guests: 2, waiter: "Оля" },
    { tableId: "a", orderId: 1, openedAt: "2026-12-01T14:00:00Z", openedMin: 1020, total: 1000, guests: 1, waiter: "Лена" },
    { tableId: "b", orderId: 3, openedAt: "2026-12-01T14:30:00Z", openedMin: 1050, total: 700, guests: 3, waiter: null },
  ]);
  assert.equal(m.size, 2);
  assert.deepEqual(m.get("a"), { tableId: "a", orderId: 1, openedAt: "2026-12-01T14:00:00Z", openedMin: 1020, total: 1500, guests: 3, waiter: "Лена", count: 3 });
  assert.equal(m.get("b")?.total, 700);
});

const target = {
  accountId: "acc",
  venues: [
    { venueId: "v1", tables: { "12": "t-8", "13": "t-9" } },
    { venueId: "v2", tables: { "40": "t-40" } },
  ],
};

test("parseOpenOrdersTargets keeps well-formed accounts and venues", () => {
  assert.deepEqual(parseOpenOrdersTargets([target, { accountId: 1 }, "x", { accountId: "b", venues: [{ venueId: "v", tables: { "1": 5 } }] }]), [
    target,
    { accountId: "b", venues: [{ venueId: "v", tables: {} }] },
  ]);
  assert.deepEqual(parseOpenOrdersTargets(null), []);
});

test("openOrdersOutcome: trusted answer — rows by linked tables of each venue, unlinked tables skipped", () => {
  const raw = [
    sample,
    { ...sample, id: 902, table: { id: 40, title: "40" }, openGuestCount: 3 },
    { ...sample, id: 903, table: { id: 77, title: "нет связи" } },
    { ...sample, id: 904, table: null },
  ];
  const out = openOrdersOutcome(target, { raw, elapsedMs: 400 });
  assert.equal(out.ok && out.ambiguous, 0);
  assert.deepEqual(out.ok && out.rows, [
    { venueId: "v1", tableId: "t-8", orderId: 901, openedAt: "2026-12-01T14:42:00.000Z", total: 3690, guests: 1, waiter: "Лена", number: "ABC123" },
    { venueId: "v2", tableId: "t-40", orderId: 902, openedAt: "2026-12-01T14:42:00.000Z", total: 3690, guests: 3, waiter: "Лена", number: "ABC123" },
  ]);
});

test("openOrdersOutcome: trusted empty answer frees the tables", () => {
  assert.deepEqual(openOrdersOutcome(target, { raw: [], elapsedMs: 300 }), { ok: true, rows: [], ambiguous: 0 });
});

test("openOrdersOutcome: slow, empty after a wait, not understood or failed — not trusted", () => {
  assert.deepEqual(openOrdersOutcome(target, { raw: [], elapsedMs: 15_000 }), { ok: false, reason: "distrusted" });
  assert.deepEqual(openOrdersOutcome(target, { raw: [sample], elapsedMs: 15_000 }), { ok: false, reason: "distrusted" });
  assert.deepEqual(openOrdersOutcome(target, { raw: [], elapsedMs: 4_000 }), { ok: false, reason: "distrusted" });
  assert.deepEqual(openOrdersOutcome(target, { raw: { error: "x" }, elapsedMs: 200 }), { ok: false, reason: "unparsed" });
  // Только заказы «с собой» после долгого ожидания — пустой для столов, но список не пуст: верим.
  assert.deepEqual(openOrdersOutcome(target, { raw: [{ ...sample, table: null }], elapsedMs: 4_000 }), { ok: true, rows: [], ambiguous: 0 });
});

function fakeClock(start = 0) {
  let t = start;
  return {
    now: () => t,
    sleep: async (ms: number) => { t += ms; },
    advance: (ms: number) => { t += ms; },
  };
}

const okPoll = { changed: 0, errors: 0 };

test("open orders tick: first poll in the request, second 30 s after the start, same 50 s deadline", async () => {
  const c = fakeClock(1000);
  const gate = createOpenOrdersGate();
  const at: number[] = [];
  const deadlines: number[] = [];
  const poll = async (d: number) => { at.push(c.now()); deadlines.push(d); c.advance(800); return { changed: 1, errors: 0 }; };
  const o = { tickStarted: 1000, deadline: 1000 + 50_000, gate, poll, now: c.now };
  assert.deepEqual(await runFirstOpenOrdersPoll(o), { polls: 1, changed: 1, errors: 0 });
  assert.deepEqual(await runSecondOpenOrdersPoll({ ...o, sleep: c.sleep }), { polls: 1, changed: 1, errors: 0 });
  assert.deepEqual(at, [1000, 31_000]);
  assert.deepEqual(deadlines, [51_000, 51_000]);
});

test("open orders tick: the first poll ran long (queue + slow answer) — no second poll", async () => {
  const c = fakeClock(0);
  const gate = createOpenOrdersGate();
  let n = 0;
  const poll = async () => { n++; c.advance(39_000); return okPoll; };
  const o = { tickStarted: 0, deadline: 50_000, gate, poll, now: c.now, sleep: c.sleep };
  await runFirstOpenOrdersPoll(o);
  assert.deepEqual(await runSecondOpenOrdersPoll(o), { polls: 0, changed: 0, errors: 0 });
  assert.equal(n, 1);
});

test("open orders tick: the first poll took 20 s — second at 30 s still fits", async () => {
  const c = fakeClock(0);
  const gate = createOpenOrdersGate();
  const at: number[] = [];
  const o = { tickStarted: 0, deadline: 50_000, gate, now: c.now, sleep: c.sleep, poll: async () => { at.push(c.now()); c.advance(20_000); return okPoll; } };
  await runFirstOpenOrdersPoll(o);
  await runSecondOpenOrdersPoll(o);
  assert.deepEqual(at, [0, 30_000]);
});

test("open orders tick: the pause overslept past the budget — no second poll", async () => {
  const c = fakeClock(0);
  const gate = createOpenOrdersGate();
  let n = 0;
  const o = { tickStarted: 0, deadline: 50_000, gate, now: c.now, poll: async () => { n++; return okPoll; } };
  await runFirstOpenOrdersPoll(o);
  await runSecondOpenOrdersPoll({ ...o, sleep: async (ms) => { c.advance(ms + 10_000); } });
  assert.equal(n, 1);
});

test("open orders tick: a newer tick started during the pause — the old tick's second poll is skipped", async () => {
  const c = fakeClock(0);
  const gate = createOpenOrdersGate();
  const at: number[] = [];
  const poll = async () => { at.push(c.now()); return okPoll; };
  await runFirstOpenOrdersPoll({ tickStarted: 0, deadline: 50_000, gate, poll, now: c.now });
  // Пока второй опрос тика 0 ждёт, начинается тик 25 с (локальный воркер или задержка cron).
  const second = runSecondOpenOrdersPoll({ tickStarted: 0, deadline: 50_000, gate, poll, now: c.now, sleep: async (ms) => {
    c.advance(25_000);
    await runFirstOpenOrdersPoll({ tickStarted: 25_000, deadline: 75_000, gate, poll, now: c.now });
    c.advance(ms - 25_000);
  } });
  assert.deepEqual(await second, { polls: 0, changed: 0, errors: 0 });
  assert.deepEqual(at, [0, 25_000]);
});

test("open orders tick: ticks every half second (local worker) poll at most once per 20 s", async () => {
  const c = fakeClock(0);
  const gate = createOpenOrdersGate();
  let n = 0;
  const poll = async () => { n++; return okPoll; };
  for (let t = 0; t < 60_000; t += 500) {
    c.advance(t - c.now());
    await runFirstOpenOrdersPoll({ tickStarted: t, deadline: t + 50_000, gate, poll, now: c.now });
  }
  assert.equal(n, Math.ceil(60_000 / OPEN_ORDERS_MIN_GAP_MS));
});

test("open orders tick: the process stops during the pause — no second poll", async () => {
  const c = fakeClock(0);
  const gate = createOpenOrdersGate();
  let n = 0;
  let stopped = false;
  const o = { tickStarted: 0, deadline: 50_000, gate, now: c.now, poll: async () => { n++; return okPoll; } };
  await runFirstOpenOrdersPoll(o);
  const r = await runSecondOpenOrdersPoll({ ...o, stopped: () => stopped, sleep: async () => { c.advance(1_000); stopped = true; } });
  assert.deepEqual(r, { polls: 0, changed: 0, errors: 0 });
  assert.equal(n, 1);
});

test("open orders tick: tick already too late — nothing; a failing poll is counted, not thrown", async () => {
  const c = fakeClock(45_000);
  let n = 0;
  assert.deepEqual(
    await runFirstOpenOrdersPoll({ tickStarted: 0, deadline: 50_000, gate: createOpenOrdersGate(), now: c.now, poll: async () => { n++; return okPoll; } }),
    { polls: 0, changed: 0, errors: 0 },
  );
  assert.equal(n, 0);
  const c2 = fakeClock(0);
  const gate = createOpenOrdersGate();
  const o = { tickStarted: 0, deadline: 50_000, gate, now: c2.now, sleep: c2.sleep, poll: async (): Promise<typeof okPoll> => { throw new Error("boom"); } };
  assert.deepEqual(await runFirstOpenOrdersPoll(o), { polls: 1, changed: 0, errors: 1 });
  assert.deepEqual(await runSecondOpenOrdersPoll(o), { polls: 1, changed: 0, errors: 1 });
});

test("openOrdersReadAllowed: a read released by the queue later than deadline − 12 s does not start", () => {
  assert.equal(openOrdersReadAllowed(38_000, 50_000), true);
  assert.equal(openOrdersReadAllowed(38_001, 50_000), false);
});

test("openOrdersOutcome: one Quick Resto table linked in two venues — skipped, not fanned out", () => {
  const twin = { accountId: "acc", venues: [{ venueId: "v1", tables: { "12": "t-8" } }, { venueId: "v2", tables: { "12": "t-x", "40": "t-40" } }] };
  const out = openOrdersOutcome(twin, { raw: [sample, { ...sample, id: 902, table: { id: 40 } }], elapsedMs: 300 });
  assert.equal(out.ok, true);
  assert.equal(out.ok && out.ambiguous, 1);
  assert.deepEqual(out.ok && out.rows.map((r) => r.tableId), ["t-40"]);
});

test("cashierCaption: appends the next reservation within 2 hours", () => {
  const o = { total: 3690, guests: 1, openedAt: "2026-12-01T14:42:00Z" };
  const plain = "Занят по кассе · 3 690 ₽ · 1 гость · с 17:42";
  const norm = (x: string) => x.replace(/\u00a0/g, " ");
  assert.equal(norm(cashierCaption(o, { startMin: 1170 }, 1080, "Europe/Moscow")), `${plain} · резерв 19:30`);
  assert.equal(norm(cashierCaption(o, { startMin: 1200 }, 1080, "Europe/Moscow")), `${plain} · резерв 20:00`);
  assert.equal(norm(cashierCaption(o, { startMin: 1201 }, 1080, "Europe/Moscow")), plain);
  assert.equal(norm(cashierCaption(o, null, 1080, "Europe/Moscow")), plain);
});

test("cashierSeatQuestion: asked only for tables with an open order", () => {
  const o = { openedAt: "2026-12-01T14:42:00Z" };
  assert.equal(cashierSeatQuestion([{ code: "8", order: o }], "Europe/Moscow"), "На столе 8 открыт заказ на кассе с 17:42. Всё равно посадить?");
  assert.equal(
    cashierSeatQuestion([{ code: "8", order: { openedAt: "2026-12-01T15:00:00Z" } }, { code: "9", order: null }, { code: "10", order: o }], "Europe/Moscow"),
    "На столах 8, 10 открыт заказ на кассе с 17:42. Всё равно посадить?",
  );
  assert.equal(cashierSeatQuestion([{ code: "8", order: null }], "Europe/Moscow"), null);
  assert.equal(cashierSeatQuestion([{ code: "8", order: o }], "Europe/Moscow", "пересадить"), "На столе 8 открыт заказ на кассе с 17:42. Всё равно пересадить?");
});

test("openOrdersOutcome: changed format — rows we cannot read are not an empty hall", () => {
  const renamed = { ...sample, openTime: undefined, openedAt: sample.openTime };
  const stringTable = { ...sample, id: 902, table: { id: "40" } };
  assert.deepEqual(openOrdersOutcome(target, { raw: [renamed, stringTable], elapsedMs: 300 }), { ok: false, reason: "unparsed" });
  // Половина не читается — тоже: пропавшие столы закрылись бы кассой.
  assert.deepEqual(openOrdersOutcome(target, { raw: [sample, renamed], elapsedMs: 300 }), { ok: false, reason: "unparsed" });
});

test("openOrdersOutcome: one odd row among readable ones and takeaway rows do not freeze the hall", () => {
  const odd = { ...sample, id: 903, openTime: null };
  const out = openOrdersOutcome(target, { raw: [sample, { ...sample, id: 902 }, odd], elapsedMs: 300 });
  assert.equal(out.ok, true);
  assert.equal(openOrdersOutcome(target, { raw: [{ ...sample, table: null }, { ...sample, table: { id: 40, deleted: true } }], elapsedMs: 300 }).ok, true);
});

test("open orders tick: the kind of failure reaches the tick answer (worker log)", async () => {
  const r = await runFirstOpenOrdersPoll({
    tickStarted: 0, deadline: 50_000, gate: createOpenOrdersGate(), now: () => 0,
    poll: async () => ({ changed: 0, errors: 1, failure: "http 500" }),
  });
  assert.deepEqual(r, { polls: 1, changed: 0, errors: 1, failure: "http 500" });
});
