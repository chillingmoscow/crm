import assert from "node:assert/strict";
import { test } from "node:test";
import { cashWalkInsAt, checksText, isCashArrival, partyText, splitDurationMin, splittableOrders, otherGuestsChoices, mergeChoices, ownWalkInsAt } from "./cash-seating.ts";
import { cashierText, checksCount, tableOrders, type HallOpenOrder } from "./open-orders.ts";
import type { HallReservation } from "./types.ts";

const order = (tableId: string, openedMin: number, extra: Partial<HallOpenOrder> = {}): HallOpenOrder => ({
  tableId, orderId: openedMin, openedAt: `2026-12-07T${String(openedMin).padStart(4, "0")}`, openedMin, total: 100, guests: 2, waiter: null, reservationId: null, ...extra,
});
const res = (id: string, extra: Partial<HallReservation> = {}): HallReservation => ({
  id, revision: 1, tableIds: ["t1"], guestId: null, startMin: 1100, durationMin: 120, partySize: 2,
  state: "seated", confirmed: true, arrivedMin: 1100, finishedMin: null, channel: "walk_in", ...extra,
});
const plain = (s: string) => s.replace(/\s/g, " ");
const walkIn = { kind: "walk_in", untouched: true, guestsUnknown: false } as const;
const arrival = { kind: "arrival", untouched: true, guestsUnknown: false } as const;

test("«2 чека, 21 962 ₽»", () => {
  assert.equal(plain(checksText(1, 500)), "1 чек, 500 ₽");
  assert.equal(plain(checksText(2, 21962.4)), "2 чека, 21 962 ₽");
  assert.equal(plain(checksText(5, 0)), "5 чеков, 0 ₽");
});

test("каждый гость заказа — отдельный чек; гости не указаны — один чек на заказ", () => {
  assert.equal(checksCount([order("t1", 1000, { guests: 2 })]), 2);
  assert.equal(checksCount([order("t1", 1000, { guests: 0 })]), 1);
  assert.equal(checksCount([order("t1", 1000, { guests: 3 }), order("t1", 1030, { guests: 0 })]), 4);
  assert.equal(checksCount([]), 0);
});

test("чеки стола считаются: сколько и на какую сумму", () => {
  const t = tableOrders([order("t1", 1030), order("t1", 1000, { guests: 0 }), order("t2", 1000, { guests: 1 })]);
  assert.deepEqual([t.get("t1")?.count, t.get("t1")?.total, t.get("t2")?.count], [3, 200, 1]);
});

test("«Занят по кассе» называет число чеков, когда их несколько", () => {
  const one = { total: 100, guests: 2, openedAt: "2026-12-01T14:42:00Z", count: 1 };
  assert.ok(!cashierText(one, "Europe/Moscow").includes("чек"));
  assert.ok(plain(cashierText({ ...one, count: 2 }, "Europe/Moscow")).startsWith("Занят по кассе · 2 чека · 100"));
});

test("«Это они же?»: только нетронутая посадка кассы за этими столами", () => {
  const rs = [
    res("cash", { cash: walkIn }),
    res("touched", { cash: { ...walkIn, untouched: false } }),
    res("arrived", { cash: arrival }),
    res("manual"),
    res("gone", { cash: walkIn, state: "finished" }),
    res("far", { cash: walkIn, tableIds: ["t9"] }),
  ];
  assert.deepEqual(cashWalkInsAt(rs, ["t1", "t2"]).map((r) => r.id), ["cash"]);
  assert.deepEqual(cashWalkInsAt(rs, ["t1"], "cash"), []);
});

test("«Это другие гости»: отделить есть что при двух своих чеках или ничьём чеке", () => {
  const r = res("a");
  const own = (m: number) => order("t1", m, { reservationId: "a" });
  const open = (orders: HallOpenOrder[]) => splittableOrders(orders, r, "t1", 540).map((o) => o.openedMin);
  assert.deepEqual(open([own(1100)]), []);
  assert.deepEqual(open([own(1150), own(1100)]), [1100, 1150]);
  assert.deepEqual(open([own(1100), order("t1", 1150)]), [1100, 1150]);
  // чужая компания, другой стол и вчерашний заказ — не в списке
  assert.deepEqual(open([order("t1", 1100, { reservationId: "b" }), order("t2", 1100), order("t1", 500)]), []);
  assert.deepEqual(splittableOrders([own(1100), own(1150)], res("a", { state: "finished" }), "t1", 540), []);
});

test("приход, отмеченный кассой, — сидят или уже ушли", () => {
  assert.equal(isCashArrival(res("a", { cash: arrival })), true);
  assert.equal(isCashArrival(res("a", { cash: arrival, state: "finished" })), true);
  assert.equal(isCashArrival(res("a", { cash: arrival, state: "booked" })), false);
  assert.equal(isCashArrival(res("a", { cash: walkIn })), false);
});

test("число гостей: касса не указала — так и пишем", () => {
  assert.equal(plain(partyText(res("a", { partySize: 5 }))), "5 гостей");
  assert.equal(partyText(res("a", { partySize: 1, cash: { ...walkIn, guestsUnknown: true } })), "гостей не указано");
});

test("«до скольки» отделённой компании: три часа, не позже следующего резерва и не в прошлом", () => {
  assert.equal(splitDurationMin(1000, null, 1010), 180);
  assert.equal(splitDurationMin(1000, 1060, 1010), 60);
  assert.equal(splitDurationMin(1000, 1010, 1005), 30);
  assert.equal(splitDurationMin(600, null, 1000), 450);
  assert.equal(splitDurationMin(100, null, 1400), 900);
});

test("«Это другие гости»: у прихода по кассе можно и вернуть резерв, и отделить часть чеков", () => {
  const tables = [{ id: "t1", code: "5" }];
  const arrival = { id: "r", state: "seated" as const, cash: { kind: "arrival" as const, untouched: true, guestsUnknown: false } };
  const one = [{ tableId: "t1", openedMin: 700, reservationId: "r" }] as never;
  const two = [{ tableId: "t1", openedMin: 700, reservationId: "r" }, { tableId: "t1", openedMin: 710, reservationId: null }] as never;
  assert.deepEqual(otherGuestsChoices(arrival, tables, one, 0).map((c) => c.label), ["Это другие гости"]);
  assert.deepEqual(otherGuestsChoices(arrival, tables, two, 0), [
    { key: "arrival", tableId: null, label: "Это другие гости" },
    { key: "t1", tableId: "t1", label: "Отделить часть чеков" },
  ]);
  // Компания, посаженная не кассой по резерву, — только отделить чеки.
  assert.deepEqual(otherGuestsChoices({ ...arrival, cash: null }, tables, two, 0), [
    { key: "t1", tableId: "t1", label: "Это другие гости" },
  ]);
});

test("«Пришли»: посадка кассы с тем же гостем или без гостя объединяется сама, даже правленая", () => {
  const touched = { ...walkIn, untouched: false };
  const rs = [
    res("same", { cash: touched, guestId: "g1", arrivedMin: 700 }),
    res("nobody", { cash: walkIn, arrivedMin: 1050 }),
    res("other", { cash: walkIn, guestId: "g2" }),
    res("manual", { guestId: "g1" }),
    res("arrived", { cash: arrival, guestId: "g1" }),
    res("gone", { cash: walkIn, guestId: "g1", state: "finished" }),
    res("far", { cash: walkIn, guestId: "g1", tableIds: ["t9"] }),
    res("wider", { cash: walkIn, guestId: "g1", tableIds: ["t1", "t9"] }),
  ];
  const booking = res("b", { state: "booked", channel: "call", guestId: "g1", startMin: 1110 });
  assert.deepEqual(ownWalkInsAt(rs, booking, ["t1"]).map((r) => r.id), ["same", "nobody"]);
  // Гость резерва не указан — сами только посадки без гостя.
  assert.deepEqual(ownWalkInsAt(rs, { ...booking, guestId: null }, ["t1"]).map((r) => r.id), ["nobody"]);
});

test("«Пришли»: давно сидящую или одну из двух безымянных компаний сами не берём", () => {
  const booking = res("b", { state: "booked", channel: "call", startMin: 1110 });
  const ids = (rs: HallReservation[]) => ownWalkInsAt(rs, booking, ["t1"]).map((r) => r.id);
  assert.deepEqual(ids([res("edge", { cash: walkIn, arrivedMin: 1050 })]), ["edge"]);
  assert.deepEqual(ids([res("old", { cash: walkIn, arrivedMin: 1049 })]), []);
  assert.deepEqual(ids([res("a", { cash: walkIn, arrivedMin: 1100 }), res("c", { cash: walkIn, arrivedMin: 1105 })]), []);
});

test("«Объединить»: остаётся резерв, посадка без резерва входит в него", () => {
  const booking = res("b", { channel: "call" });
  const walk = res("w", { arrivedMin: 1060 });
  const pairs = (r: HallReservation, rs: HallReservation[]) => mergeChoices(r, rs).map((c) => [c.keep.id, c.absorbed.id]);
  assert.deepEqual(pairs(booking, [booking, walk]), [["b", "w"]]);
  assert.deepEqual(pairs(walk, [booking, walk]), [["b", "w"]]);
  // Две посадки без резерва — остаётся та, из меню которой объединяют.
  assert.deepEqual(pairs(walk, [walk, res("w2")]), [["w", "w2"]]);
  // Два резерва, разные столы, не сидят — объединять нечего.
  assert.deepEqual(pairs(booking, [booking, res("b2", { channel: "call" })]), []);
  assert.deepEqual(pairs(booking, [booking, res("far", { tableIds: ["t9"] })]), []);
  assert.deepEqual(pairs(booking, [booking, res("done", { state: "finished" })]), []);
  assert.deepEqual(pairs({ ...booking, state: "booked" }, [walk]), []);
  // Посадка занимает стол, которого у резерва нет, — сначала пересадить.
  assert.deepEqual(pairs(booking, [booking, res("wide", { tableIds: ["t1", "t9"] })]), []);
});
