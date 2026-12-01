import { test } from "node:test";
import assert from "node:assert/strict";
import { chartHours, hallGroups, hallOccupancy, hallOverview, hallScope, loadAt } from "./overview.ts";
import type { HallReservation, HallTable } from "./types.ts";

const table = (id: string, extra: Partial<HallTable> = {}): HallTable => ({
  id, hallId: "h1", code: id, name: id, comfortGuests: 4, maxGuests: 4, seatingNote: null, description: null, console: null,
  isVip: false, vipHourPrice: null, sortOrder: 0, closedToday: false, archived: false, ...extra,
});
const res = (id: string, extra: Partial<HallReservation> = {}): HallReservation => ({
  id, revision: 1, tableIds: ["t1"], guestId: null, startMin: 1200, durationMin: 120,
  partySize: 2, state: "booked", confirmed: true, arrivedMin: null, finishedMin: null,
  channel: "call", ...extra,
});

test("load follows the database stints: a seated move holds the new table from the move, the old one until it", () => {
  const ts = [table("t1"), table("t2")];
  // Пришли в 20:00 за t1, в 20:50 пересадили за t2; бронь до 22:00.
  const moved = res("m", {
    state: "seated", tableIds: ["t2"], arrivedMin: 1200, startMin: 1200, durationMin: 120,
    stints: [
      { tableId: "t1", fromMin: 1200, toMin: 1250, current: false },
      { tableId: "t2", fromMin: 1250, toMin: 1320, current: true },
    ],
  });
  assert.equal(loadAt(ts, [moved], 1220, 1260), 0.5); // до пересадки — t1
  assert.equal(loadAt(ts, [moved], 1260, 1260), 0.5); // после — t2, t1 свободен
  assert.equal(loadAt([table("t1")], [moved], 1260, 1260), 0, "the old table is free after the move");
  assert.equal(loadAt([table("t2")], [moved], 1220, 1260), 0, "the new table was not taken before the move");
  // Засиделись: текущий стол — до «сейчас».
  const over = res("o", { state: "seated", arrivedMin: 1200, durationMin: 60, stints: [{ tableId: "t1", fromMin: 1200, toMin: 1300, current: true, overstay: true }] });
  assert.equal(loadAt([table("t1")], [over], 1290, 1300), 1);
  // Отмена стол не занимает (строк базы нет).
  assert.equal(loadAt([table("t1")], [res("c", { state: "cancelled", stints: [] })], 1250, 1000), 0);
});

test("overview load of a hall keeps the old table of a booking moved to another hall", () => {
  const ts = [table("t1"), table("t2", { hallId: "h2" })];
  const moved = res("m", {
    state: "seated", tableIds: ["t2"], arrivedMin: 1200, startMin: 1200, durationMin: 120,
    stints: [
      { tableId: "t1", fromMin: 1200, toMin: 1250, current: false },
      { tableId: "t2", fromMin: 1250, toMin: 1320, current: true },
    ],
  });
  const scope = hallScope(ts, [moved], ["h1"]);
  assert.equal(scope.reservations.length, 0, "the booking is now in the other hall");
  const o = hallOverview(scope.tables, scope.reservations, 1300, 9, [moved]);
  assert.equal(o.bars.find((b) => b.hourMin === 1200)?.share, 1, "20:00–21:00 the guests sat at t1");
  assert.equal(o.guestsNow, 0);
});

test("finished bookings still count in past load", () => {
  const ts = [table("t1"), table("t2")];
  const rs = [res("a", { state: "finished", arrivedMin: 1200, finishedMin: 1300 })];
  assert.equal(loadAt(ts, rs, 1250, 1400), 0.5);
  assert.equal(loadAt(ts, rs, 1310, 1400), 0);
});

test("closed and archived tables are out of load", () => {
  const ts = [table("t1"), table("t2", { closedToday: true }), table("t3", { archived: true })];
  assert.equal(loadAt(ts, [res("a")], 1210, 1000), 1);
  assert.deepEqual(hallOccupancy(ts, [res("a", { state: "seated", arrivedMin: 1200 })]), { busy: 1, total: 1 });
});

test("hall scope keeps multi-table booking if one table is in the hall", () => {
  const ts = [table("t1"), table("t2", { hallId: "h2" })];
  const rs = [res("a", { tableIds: ["t1", "t2"] }), res("b", { tableIds: ["t2"] })];
  assert.deepEqual(hallScope(ts, rs, ["h1"]).reservations.map((r) => r.id), ["a"]);
  assert.deepEqual(hallScope(ts, rs, ["h2"]).reservations.map((r) => r.id), ["a", "b"]);
  assert.equal(hallScope(ts, rs, null).reservations.length, 2);
});

test("chart hours default 14:00–03:00", () => {
  const hours = chartHours([], 1215, 9);
  assert.equal(hours[0], 840);
  assert.equal(hours[hours.length - 1], 1560); // 02:00 — последний час до 03:00
  assert.equal(hours.length, 13);
});

test("chart hours widen to bookings and clamp to business day", () => {
  const hours = chartHours([res("a", { startMin: 720, durationMin: 60 }), res("b", { startMin: 1620, durationMin: 600 })], 1000, 9);
  assert.equal(hours[0], 720);
  assert.equal(hours[hours.length - 1] + 60, 33 * 60); // конец рабочего дня 09:00 следующего утра
});

test("overview metrics", () => {
  const ts = [table("t1"), table("t2"), table("t3"), table("t4")];
  const rs = [
    res("seat", { tableIds: ["t1"], state: "seated", arrivedMin: 1150, startMin: 1140, durationMin: 150, partySize: 3 }),
    res("late", { tableIds: ["t2"], startMin: 1200, partySize: 4 }), // 10 мин опоздания
    res("soon", { tableIds: ["t3"], startMin: 1230, partySize: 2 }),
    res("done", { tableIds: ["t4"], state: "finished", arrivedMin: 1000, finishedMin: 1145, startMin: 990, durationMin: 180 }),
    res("cancel", { tableIds: ["t4"], state: "cancelled", startMin: 1260 }),
  ];
  const o = hallOverview(ts, rs, 1210, 9);
  assert.equal(o.guestsNow, 3);
  assert.equal(o.busyTables, 1);
  assert.equal(o.liveTables, 4);
  assert.equal(o.loadNow, 0.25);
  assert.deepEqual(o.waiting, { count: 2, guests: 6, late: 1 });
  assert.equal(o.turnover, 1); // 4 брони без отмены на 4 стола
  assert.deepEqual(o.dayTotal, { count: 4, guests: 11 });
  assert.equal(o.avgSeatMin, (150 + 120 + 120 + 145) / 4);
  // пик впереди: 20:30 (1230) — заняты t1, t2, t3
  assert.deepEqual(o.peak, { atMin: 1230, share: 0.75 });
  const now = o.bars.find((b) => b.phase === "now");
  assert.equal(now?.hourMin, 1200);
  assert.ok(o.bars.filter((b) => b.phase === "past").every((b) => b.hourMin + 60 <= 1210));
});

test("no tables: load and turnover unknown", () => {
  const o = hallOverview([], [], 1200, 9);
  assert.equal(o.loadNow, null);
  assert.equal(o.turnover, null);
  assert.equal(o.avgSeatMin, null);
  assert.equal(o.peak, null);
});

test("past day peak looks at whole day", () => {
  const o = hallOverview([table("t1")], [res("a", { state: "finished", arrivedMin: 1200, finishedMin: 1320 })], 5000, 9);
  assert.deepEqual(o.peak, { atMin: 1200, share: 1 });
  assert.ok(o.bars.every((b) => b.phase === "past"));
});

test("hall groups: one group for a chosen hall or a single hall, else per hall with unknown at the end", () => {
  const halls = [{ id: "h1", name: "Основной" }, { id: "h2", name: "Веранда" }];
  const ts = [table("t1"), table("t2", { hallId: "h2" }), table("t3", { hallId: "gone" })];
  assert.deepEqual(hallGroups(halls, ts, ["h1"]).map((g) => [g.id, g.name, g.tables.length]), [["all", null, 3]]);
  assert.deepEqual(hallGroups(halls.slice(0, 1), ts, null).map((g) => g.id), ["all"]);
  assert.deepEqual(hallGroups(halls, ts, null).map((g) => [g.id, g.name, g.tables.map((t) => t.id)]), [
    ["h1", "Основной", ["t1"]], ["h2", "Веранда", ["t2"]], ["other", null, ["t3"]],
  ]);
  assert.deepEqual(hallGroups([...halls, { id: "h3", name: "Пусто" }], ts.slice(0, 2), null).map((g) => g.id), ["h1", "h2"]);
});

test("hall groups and scope: several chosen halls keep their headers, others are hidden", () => {
  const halls = [{ id: "h1", name: "Основной" }, { id: "h2", name: "Малый" }, { id: "h3", name: "Веранда" }];
  const ts = [table("t1"), table("t2", { hallId: "h2" }), table("t3", { hallId: "h3" })];
  const scope = hallScope(ts, [], ["h1", "h2"]);
  assert.deepEqual(scope.tables.map((t) => t.id), ["t1", "t2"]);
  assert.deepEqual(hallGroups(halls, scope.tables, ["h1", "h2"]).map((g) => [g.id, g.name]), [["h1", "Основной"], ["h2", "Малый"]]);
});

test("overview load shows departed overstayers until they left", () => {
  const r = res("late-leave", {
    state: "finished", startMin: 1080, arrivedMin: 1080, durationMin: 120, finishedMin: 1240,
    stints: [{ tableId: "t1", fromMin: 1080, toMin: 1200, current: true }],
  });
  assert.equal(loadAt([table("t1")], [r], 1220, 1300), 1, "20:20 — guests still sat there");
  assert.equal(loadAt([table("t1")], [r], 1240, 1300), 0);
});

test("«В зале сейчас» counts guests carried over from a past day; waiting and turnover do not", () => {
  const carried = res("c", {
    state: "seated", startMin: -120, arrivedMin: -115, durationMin: 180, partySize: 3, carriedFrom: "2026-11-28",
    stints: [{ tableId: "t1", fromMin: -115, toMin: 1215, current: true, overstay: true }],
  });
  const booked = res("b", { tableIds: ["t2"], startMin: 1290 });
  const o = hallOverview([table("t1"), table("t2")], [booked], 1215, 9, [booked], [carried]);
  assert.equal(o.guestsNow, 3);
  assert.equal(o.busyTables, 1);
  assert.equal(o.waiting.count, 1);
  assert.equal(o.dayTotal.count, 1);
  assert.equal(hallOccupancy([table("t1"), table("t2")], [booked, carried]).busy, 1);
});

test("a table busy by the cashier is not «free now»: counted busy, its guests are in the hall", () => {
  const ts = [table("t1"), table("t2"), table("t3")];
  const seated = res("s", { state: "seated", arrivedMin: 1200, partySize: 2 });
  const booked = res("b", { tableIds: ["t2"], startMin: 1290 });
  // t2: резерв позже, сейчас — открытый заказ; t1: сидят и тоже заказ (не считаем дважды).
  const cashier = new Map([["t2", { guests: 3 }], ["t1", { guests: 2 }]]);
  const o = hallOverview(ts, [seated, booked], 1215, 9, [seated, booked], [], cashier);
  assert.equal(o.busyTables, 2);
  assert.equal(o.loadNow, 2 / 3);
  assert.equal(o.guestsNow, 5);
  assert.deepEqual(hallOccupancy(ts, [seated, booked], cashier), { busy: 2, total: 3 });
  // Закрытый на сегодня стол с заказом в загрузку не входит.
  assert.equal(hallOccupancy([table("t1", { closedToday: true })], [], new Map([["t1", { guests: 1 }]])).busy, 0);
});
