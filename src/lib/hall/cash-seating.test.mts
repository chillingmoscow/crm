import assert from "node:assert/strict";
import { test } from "node:test";
import { tableCard } from "./card.ts";
import { cashDurationMin, cashRows, cashSeatings, cashTotalText, isCashRow } from "./cash-seating.ts";
import { reservationBadge } from "./reservations.ts";
import type { HallOpenOrder } from "./open-orders.ts";
import type { HallReservation, HallTable } from "./types.ts";

const order = (tableId: string, openedMin: number, extra: Partial<HallOpenOrder> = {}): HallOpenOrder => ({
  tableId, orderId: openedMin, openedAt: `2026-12-07T${openedMin}`, openedMin, total: 100, guests: 2, waiter: null, reservationId: null, ...extra,
});
const res = (state: HallReservation["state"], tableIds: string[], startMin = 1100): HallReservation => ({
  id: `${state}-${startMin}`, revision: 1, tableIds, guestId: null, startMin, durationMin: 120, partySize: 2,
  state, confirmed: true, arrivedMin: null, finishedMin: null, channel: "call",
});
const run = (orders: HallOpenOrder[], rs: HallReservation[] = [], held: string[] = [], isToday = true) =>
  cashSeatings(orders, rs, new Set(held), isToday, 540);

test("свободный стол с заказом — посадка по кассе", () => {
  assert.deepEqual(run([order("t1", 1000, { waiter: "Официант" })]), [
    { tableId: "t1", openedAt: ["2026-12-07T1000"], openedMin: 1000, total: 100, guests: 2, waiter: "Официант" },
  ]);
});

test("два заказа стола — одна компания: сумма и раннее время", () => {
  const [s] = run([order("t1", 1030), order("t1", 1000)]);
  assert.equal(s.openedMin, 1000);
  assert.equal(s.total, 200);
  assert.equal(s.guests, 4);
  assert.deepEqual(s.openedAt, ["2026-12-07T1000", "2026-12-07T1030"]);
});

test("посадки нет: прошлый день, чужой день, чек уже записан, за столом сидят, ждём ответа «Это он?»", () => {
  assert.equal(run([order("t1", 500)]).length, 0);
  assert.equal(run([order("t1", 1000)], [], [], false).length, 0);
  assert.equal(run([order("t1", 1000, { reservationId: "r" })]).length, 0);
  assert.equal(run([order("t1", 1000)], [res("seated", ["t1"])]).length, 0);
  assert.equal(run([order("t1", 1000)], [], ["t1"]).length, 0);
});

test("ждущий резерв на столе посадке по кассе не мешает", () => {
  assert.equal(run([order("t1", 1000)], [res("booked", ["t1"])]).length, 1);
});

test("«до скольки»: три часа, но не позже следующего резерва и не меньше получаса", () => {
  assert.equal(cashDurationMin(1000, null), 180);
  assert.equal(cashDurationMin(1000, 1060), 60);
  assert.equal(cashDurationMin(1000, 1010), 30);
});

test("строки экрана: «сидят» без гостя, приход — открытие чека, до следующего резерва", () => {
  const [row] = cashRows(run([order("t1", 1000, { guests: 0 })]), [res("booked", ["t1"], 1090)]);
  assert.equal(row.id, "cash:t1");
  assert.equal(row.state, "seated");
  assert.equal(row.channel, "walk_in");
  assert.equal(row.arrivedMin, 1000);
  assert.equal(row.startMin, 1000);
  assert.equal(row.durationMin, 90);
  assert.equal(row.partySize, 0);
  assert.equal(row.guest, null);
  assert.equal(row.cash.total, 100);
  assert.equal(isCashRow(row), true);
  assert.equal(isCashRow(res("seated", ["t1"])), false);
});

test("карточка и «Список» посадки по кассе — просто «Сидят», без «время вышло»", () => {
  const rows = cashRows(run([order("t1", 600)]), []);
  const table = { id: "t1", closedToday: false } as unknown as HallTable;
  const model = tableCard(table, rows, 1200, true);
  assert.equal(model.kind, "seated");
  assert.equal(model.label, "Сидят");
  assert.equal(model.alert, null);
  assert.equal(model.freesAt, null);
  assert.deepEqual(reservationBadge(rows[0], rows, 1200, true, false), { label: "Сидят", tone: model.tone });
});

test("сумма кассы", () => {
  assert.equal(cashTotalText(21962.4), "Касса: 21\u00a0962 ₽");
});
