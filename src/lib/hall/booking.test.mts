import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addMonths, channelForContact, contactValid, dayLabel, daysBetween, defaultSelection, durationOptions, guestInput,
  keepSelection, monthCells, monthTitle, newGuestFromQuery, rankTables, shiftDayMinutes, startAllowed, startOptions,
  tablePairs, tablesLabel, weekChips,
} from "./booking.ts";
import type { HallReservation, HallTable } from "./types.ts";

const table = (code: string, over: Partial<HallTable> = {}): HallTable => ({
  id: `t${code}`, hallId: "h1", code, name: `Стол ${code}`, comfortGuests: 4, maxGuests: 4, seatingNote: null, description: null, console: null,
  isVip: false, vipHourPrice: null, sortOrder: Number(code) || 0, closedToday: false, archived: false, ...over,
});
const res = (id: string, tableIds: string[], startMin: number, durationMin: number, over: Partial<HallReservation> = {}): HallReservation => ({
  id, revision: 1, tableIds, guestId: null, startMin, durationMin, partySize: 2, state: "booked", confirmed: true,
  arrivedMin: null, finishedMin: null, channel: "call", ...over,
});
const q = (over = {}) => ({ startMin: 20 * 60, durationMin: 180, partySize: 2, console: false, vip: false, ...over });

test("week chips: today, tomorrow, then weekday", () => {
  const w = weekChips("2026-11-28");
  assert.equal(w.length, 7);
  assert.deepEqual(w.slice(0, 3).map((c) => [c.top, c.day]), [["Сегодня", 28], ["Завтра", 29], ["пн", 30]]);
  assert.equal(w[6].date, "2026-12-04");
});

test("day label and day arithmetic", () => {
  assert.equal(dayLabel("2026-11-28", "2026-11-28"), "сегодня");
  assert.equal(dayLabel("2026-11-29", "2026-11-28"), "завтра");
  assert.equal(dayLabel("2026-12-12", "2026-11-28"), "сб, 12 декабря");
  assert.equal(daysBetween("2026-11-28", "2026-12-12"), 14);
  // 20:00 сегодня — это 20:00 − 1440 в минутах завтрашнего рабочего дня.
  assert.equal(shiftDayMinutes(1200, "2026-11-28", "2026-11-29"), -240);
});

test("month cells start on Monday", () => {
  const cells = monthCells("2026-12");
  // 1 декабря 2026 — вторник: одна пустая клетка.
  assert.equal(cells[0], null);
  assert.deepEqual(cells[1], { date: "2026-12-01", day: 1 });
  assert.equal(cells.filter(Boolean).length, 31);
  assert.equal(monthTitle("2026-12"), "Декабрь 2026");
  assert.equal(addMonths("2026-12", 1), "2027-01");
  assert.equal(addMonths("2026-01", -1), "2025-12");
});

test("start options: other day 14:00–02:00, today from the next half hour", () => {
  const other = startOptions(null);
  assert.equal(other[0].label, "14:00");
  assert.equal(other.at(-1)?.label, "02:00");
  assert.equal(other.length, 25);
  const today = startOptions(20 * 60 + 15);
  assert.equal(today[0].value, 20 * 60 + 30);
  assert.equal(startOptions(26 * 60 + 40).length, 0);
  assert.equal(startAllowed(20 * 60 + 11, 20 * 60 + 15), true);
  assert.equal(startAllowed(20 * 60, 20 * 60 + 15), false);
  assert.equal(startAllowed(10 * 60, null), true);
});

test("duration options carry the leave time and «До закрытия»", () => {
  const o = durationOptions(23 * 60 + 10);
  assert.equal(o[0].label, "1 ч");
  assert.equal(o.find((x) => x.value === 150)?.label, "2 ч 30 мин");
  assert.equal(o.find((x) => x.value === 180)?.hint, "до 02:10");
  const close = o.at(-1)!;
  assert.equal(close.label, "До закрытия");
  assert.equal(close.value, 230);
  assert.equal(close.hint, "до 03:00 · 3 ч 50 мин");
  assert.equal(durationOptions(null)[0].hint, undefined);
  // До закрытия ровно 3 часа — отдельный вариант не нужен.
  assert.equal(durationOptions(24 * 60).some((x) => x.label === "До закрытия"), false);
});

test("rank: favourite first, then sized, crowded, roomy; busy/small/console/vip reasons", () => {
  const tables = [
    table("1", { comfortGuests: 6, maxGuests: 6 }),
    table("2", { comfortGuests: 4, maxGuests: 4 }),
    table("3", { comfortGuests: 8, maxGuests: 8 }),
    table("8", { comfortGuests: 2, maxGuests: 4 }),
    table("4", { maxGuests: 2 }),
    table("5"),
    table("6", { closedToday: true }),
    table("7", { archived: true }),
  ];
  const rs = [res("r5", ["t5"], 19 * 60, 120, { state: "seated" })];
  const r = rankTables(tables, rs, { ...q({ partySize: 3 }), nowMin: 19 * 60 + 30 }, ["t3"]);
  assert.deepEqual(r.fit.map((x) => x.table.code), ["3", "2", "8", "1"]);
  assert.equal(r.fit[0].favourite, true);
  assert.deepEqual(r.fit.map((x) => x.fit), ["roomy", "sized", "crowded", "roomy"]);
  assert.deepEqual(r.unfit.map((x) => [x.table.code, x.reason]), [["4", "small"], ["5", "busy"]]);
  assert.deepEqual(r.unfit[1].busy, { reservationId: "r5", from: 19 * 60, to: 21 * 60, overstay: false });
  assert.equal(r.pairs.length, 0);

  const wants = rankTables([table("1", { console: "ps5" }), table("2"), table("3", { isVip: true })], [], q({ console: true }));
  assert.deepEqual(wants.fit.map((x) => x.table.code), ["1"]);
  assert.deepEqual(wants.unfit.map((x) => x.reason), ["no_console", "no_console"]);
});

test("rank: next booking and tight gap", () => {
  const rs = [res("a", ["t1"], 23 * 60 + 30, 120), res("b", ["t2"], 25 * 60, 120)];
  const r = rankTables([table("1"), table("2"), table("3")], rs, q());
  const by = Object.fromEntries(r.fit.map((x) => [x.table.code, x]));
  assert.equal(by["1"].nextStartMin, 23 * 60 + 30);
  assert.equal(by["1"].tight, true);
  assert.equal(by["2"].tight, false);
  assert.equal(by["3"].nextStartMin, null);
});

test("pairs of adjacent tables when one table is too small", () => {
  const tables = [
    table("1", { maxGuests: 4, sortOrder: 1 }),
    table("2", { maxGuests: 4, sortOrder: 2 }),
    table("3", { maxGuests: 6, sortOrder: 3 }),
    table("9", { maxGuests: 6, sortOrder: 1, hallId: "h2" }),
  ];
  const r = rankTables(tables, [], q({ partySize: 8 }));
  assert.equal(r.fit.length, 0);
  // 1+2 (8), 2+3 (10); 3 и 9 в разных залах — не пара.
  assert.deepEqual(r.pairs.map((p) => [p.tables.map((t) => t.code).join("+"), p.capacity]), [["1+2", 8], ["2+3", 10]]);
  // Занятый стол рвёт соседство.
  const busy = tablePairs(tables, [res("x", ["t2"], 20 * 60, 60)], q({ partySize: 8 }));
  assert.equal(busy.length, 0);
  // PlayStation — хотя бы у одного стола пары.
  const ps = tablePairs([table("1", { console: "ps4" }), table("2"), table("3")], [], q({ partySize: 6, console: true }));
  assert.deepEqual(ps.map((p) => p.tables.map((t) => t.code).join("+")), ["1+2"]);
  assert.deepEqual(defaultSelection(r), ["t1", "t2"]);
});

test("selection keeps only free tables after a refresh", () => {
  const tables = [table("1"), table("2"), table("3")];
  const before = rankTables(tables, [], q());
  assert.deepEqual(defaultSelection(before), ["t1"]);
  const after = rankTables(tables, [res("x", ["t1"], 20 * 60, 60)], q());
  assert.deepEqual(keepSelection(["t1", "t2"], after), ["t2"]);
  assert.deepEqual(defaultSelection(rankTables([], [], q())), []);
});

test("new guest from the search text", () => {
  assert.deepEqual(newGuestFromQuery("Анна"), { kind: "new", name: "Анна", contactKind: "phone", contact: "" });
  assert.deepEqual(newGuestFromQuery("@anna_k"), { kind: "new", name: "", contactKind: "telegram", contact: "@anna_k" });
  assert.deepEqual(newGuestFromQuery("+7 916 123-45-67"), { kind: "new", name: "", contactKind: "phone", contact: "+7 916 123-45-67" });
  assert.equal(contactValid("phone", ""), true);
  assert.equal(contactValid("phone", "916 12"), false);
  assert.equal(contactValid("telegram", "@anna"), true);
  assert.deepEqual(guestInput({ kind: "new", name: " Анна ", contactKind: "phone", contact: "8 916 123 45 67" }), {
    name: "Анна", contactKind: "phone", contact: "+79161234567",
  });
  assert.deepEqual(guestInput({ kind: "new", name: "Анна", contactKind: "telegram", contact: " " }), {
    name: "Анна", contactKind: null, contact: null,
  });
  assert.equal(channelForContact("whatsapp"), "whatsapp");
  assert.equal(channelForContact("phone"), "call");
  assert.equal(tablesLabel([{ code: "2" }, { code: "5" }]), "столы 2, 5");
  assert.equal(tablesLabel([{ code: "V1" }]), "стол V1");
});
