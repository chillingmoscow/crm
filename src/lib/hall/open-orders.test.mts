import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cashierSeatQuestion,
  cashierText,
  openOrdersOutcome,
  parseOpenOrdersTargets,
  runOpenOrdersTicks,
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
  identifierForClient: "secret-ish",
  openTime: "2026-12-01T14:42:00Z",
  tableOrderTotalMinusPayment: 3690,
  openGuestCount: 1,
  table: { id: 12, title: "8", deleted: false },
  currentWaiter: { id: 1, title: "Лена" },
  tableScheme: { id: 1, title: "Зал" },
};

test("parseOpenOrders maps a Quick Resto row", () => {
  assert.deepEqual(parseOpenOrders([sample]), [
    { orderId: 901, qrTableId: 12, openedAt: "2026-12-01T14:42:00.000Z", total: 3690, guests: 1, waiter: "Лена" },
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
  assert.deepEqual(o, { orderId: 5, qrTableId: 3, openedAt: "2026-12-01T10:00:00.000Z", total: 0, guests: 0, waiter: null });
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

test("tableOrders: one entry per table, several orders — sum and the earliest", () => {
  const m = tableOrders([
    { tableId: "a", orderId: 2, openedAt: "2026-12-01T15:00:00Z", openedMin: 1080, total: 500, guests: 2, waiter: "Оля" },
    { tableId: "a", orderId: 1, openedAt: "2026-12-01T14:00:00Z", openedMin: 1020, total: 1000, guests: 1, waiter: "Лена" },
    { tableId: "b", orderId: 3, openedAt: "2026-12-01T14:30:00Z", openedMin: 1050, total: 700, guests: 3, waiter: null },
  ]);
  assert.equal(m.size, 2);
  assert.deepEqual(m.get("a"), { tableId: "a", orderId: 1, openedAt: "2026-12-01T14:00:00Z", openedMin: 1020, total: 1500, guests: 3, waiter: "Лена" });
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
  assert.equal(out.ok, true);
  assert.deepEqual(out.ok && out.rows, [
    { venueId: "v1", tableId: "t-8", orderId: 901, openedAt: "2026-12-01T14:42:00.000Z", total: 3690, guests: 1, waiter: "Лена" },
    { venueId: "v2", tableId: "t-40", orderId: 902, openedAt: "2026-12-01T14:42:00.000Z", total: 3690, guests: 3, waiter: "Лена" },
  ]);
});

test("openOrdersOutcome: trusted empty answer frees the tables", () => {
  assert.deepEqual(openOrdersOutcome(target, { raw: [], elapsedMs: 300 }), { ok: true, rows: [] });
});

test("openOrdersOutcome: slow, empty after a wait, not understood or failed — not trusted", () => {
  assert.deepEqual(openOrdersOutcome(target, { raw: [], elapsedMs: 15_000 }), { ok: false, reason: "distrusted" });
  assert.deepEqual(openOrdersOutcome(target, { raw: [sample], elapsedMs: 15_000 }), { ok: false, reason: "distrusted" });
  assert.deepEqual(openOrdersOutcome(target, { raw: [], elapsedMs: 4_000 }), { ok: false, reason: "distrusted" });
  assert.deepEqual(openOrdersOutcome(target, { raw: { error: "x" }, elapsedMs: 200 }), { ok: false, reason: "unparsed" });
  // Только заказы «с собой» после долгого ожидания — пустой для столов, но список не пуст: верим.
  assert.deepEqual(openOrdersOutcome(target, { raw: [{ ...sample, table: null }], elapsedMs: 4_000 }), { ok: true, rows: [] });
});

function fakeClock(start = 0) {
  let t = start;
  return {
    now: () => t,
    sleep: async (ms: number) => { t += ms; },
    advance: (ms: number) => { t += ms; },
  };
}

test("runOpenOrdersTicks: two polls when the tick has room — now and 30 s after the start", async () => {
  const c = fakeClock(1000);
  const at: number[] = [];
  const r = await runOpenOrdersTicks({ deadline: 1000 + 50_000, now: c.now, sleep: c.sleep, poll: async () => { at.push(c.now()); c.advance(800); return { changed: 1, errors: 0 }; } });
  assert.deepEqual(at, [1000, 31_000]);
  assert.deepEqual(r, { polls: 2, changed: 2, errors: 0 });
});

test("runOpenOrdersTicks: no second poll when it would not finish before the deadline", async () => {
  const c = fakeClock(0);
  let n = 0;
  const r = await runOpenOrdersTicks({ deadline: 40_000, now: c.now, sleep: c.sleep, poll: async () => { n++; return { changed: 0, errors: 1 }; } });
  assert.equal(n, 1);
  assert.deepEqual(r, { polls: 1, changed: 0, errors: 1 });
});

test("runOpenOrdersTicks: a failing poll is counted, not thrown", async () => {
  const c = fakeClock(0);
  const r = await runOpenOrdersTicks({ deadline: 50_000, now: c.now, sleep: c.sleep, poll: async () => { throw new Error("boom"); } });
  assert.deepEqual(r, { polls: 2, changed: 0, errors: 2 });
});

test("cashierSeatQuestion: asked only for tables with an open order", () => {
  const o = { openedAt: "2026-12-01T14:42:00Z" };
  assert.equal(cashierSeatQuestion([{ code: "8", order: o }], "Europe/Moscow"), "На столе 8 открыт заказ на кассе с 17:42. Всё равно посадить?");
  assert.equal(
    cashierSeatQuestion([{ code: "8", order: { openedAt: "2026-12-01T15:00:00Z" } }, { code: "9", order: null }, { code: "10", order: o }], "Europe/Moscow"),
    "На столах 8, 10 открыт заказ на кассе с 17:42. Всё равно посадить?",
  );
  assert.equal(cashierSeatQuestion([{ code: "8", order: null }], "Europe/Moscow"), null);
});
