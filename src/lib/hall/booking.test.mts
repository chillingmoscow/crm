import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addMonths, channelForContact, contactValid, dayLabel, daysBetween, defaultSelection, durationOptions, guestInput,
  groupByHall, keepSelection, reentrySelection, monthCells, monthTitle, newGuestFromQuery, rankTables, shiftDayMinutes, startAllowed, startOptions,
  selectableIds, selectionProblem, tablePairs, tablesLabel, weekChips,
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
  assert.equal(r.fit[0].favouriteRank, 1);
  assert.deepEqual(r.fit.map((x) => x.fit), ["roomy", "sized", "crowded", "roomy"]);
  assert.deepEqual(r.unfit.map((x) => [x.table.code, x.reason]), [["4", "small"], ["5", "busy"]]);
  assert.deepEqual(r.unfit[1].busy, { reservationId: "r5", from: 19 * 60, to: 21 * 60, overstay: false });
  assert.equal(r.pairs.length, 0);

  const wants = rankTables([table("1", { console: "ps5" }), table("2"), table("3", { isVip: true })], [], q({ console: true }));
  assert.deepEqual(wants.fit.map((x) => x.table.code), ["1"]);
  assert.deepEqual(wants.unfit.map((x) => x.reason), ["no_console", "no_console"]);
});

test("favourite rank: guest's order, only tables that seat the party; busy keeps the mark", () => {
  const tables = [
    table("1", { comfortGuests: 2, maxGuests: 2 }),
    table("2"),
    table("3"),
    table("4"),
  ];
  const favs = ["t1", "t2", "t3"];
  const r = rankTables(tables, [res("x", ["t3"], 20 * 60, 60)], q({ partySize: 4 }), favs);
  // Любимый на 2 места при 4 гостях — без метки, номера остальных не сдвигаются.
  assert.deepEqual(r.fit.map((x) => [x.table.code, x.favouriteRank]), [["2", 2], ["4", null]]);
  assert.deepEqual(r.unfit.map((x) => [x.table.code, x.reason, x.favouriteRank]), [["1", "small", null], ["3", "busy", 3]]);
  // Двое — все три подходят, по порядку любимых.
  const two = rankTables(tables, [], q({ partySize: 2 }), ["t3", "t1", "t2"]);
  assert.deepEqual(two.fit.map((x) => [x.table.code, x.favouriteRank]), [["3", 1], ["1", 2], ["2", 3], ["4", null]]);
});

test("halls: the hall of the best favourite goes first only when asked", () => {
  const halls = [{ id: "h1", name: "A", sortOrder: 1 }, { id: "h2", name: "B", sortOrder: 2 }, { id: "h3", name: "C", sortOrder: 3 }];
  const row = (code: string, hallId: string, favouriteRank: number | null) => ({ table: table(code, { hallId }), favouriteRank });
  const rows = [row("5", "h3", 1), row("3", "h2", 2), row("1", "h1", null)];
  assert.deepEqual(groupByHall(rows, halls, { favouriteFirst: true }).map((g) => g.hall.id), ["h3", "h2", "h1"]);
  assert.deepEqual(groupByHall(rows, halls).map((g) => g.hall.id), ["h1", "h2", "h3"]);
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

test("several tables: any but busy can be picked; capacity is summed", () => {
  const tables = [table("1", { maxGuests: 2 }), table("10", { maxGuests: 4 }), table("11", { maxGuests: 4 }), table("12", { maxGuests: 8 })];
  const r = rankTables(tables, [res("x", ["t12"], 20 * 60, 60)], q({ partySize: 3 }));
  const ids = selectableIds(r);
  assert.equal(r.unfit.find((u) => u.table.id === "t1")?.reason, "small");
  assert.ok(ids.has("t1"));
  assert.ok(!ids.has("t12"));
  // Занятый с тех пор стол снимается, «маленький» остаётся.
  assert.deepEqual(keepSelection(["t1", "t12"], r), ["t1"]);
  const by = (...codes: string[]) => tables.filter((t) => codes.includes(t.code));
  assert.equal(selectionProblem([], r, 3), "Выберите стол");
  assert.equal(selectionProblem(by("1"), r, 3), "Стол 1 не подходит — выберите другой или добавьте ещё столы");
  assert.equal(selectionProblem(by("10"), r, 3), null);
  // 9 гостей за 4+4 — мало мест.
  const r9 = rankTables(tables, [], q({ partySize: 9 }));
  assert.equal(selectionProblem(by("10", "11"), r9, 9), "За выбранными столами 8 мест — гостей больше");
  assert.equal(selectionProblem(by("10", "11", "1"), r9, 9), null);
  // Весь зал на 3 гостей: оба стола «большие» — можно.
  const small = [table("10", { maxGuests: 4, comfortGuests: 2 }), table("11", { maxGuests: 4, comfortGuests: 2 })];
  const r3 = rankTables(small, [], q({ partySize: 3 }));
  assert.equal(selectionProblem(small, r3, 3), null);
  // Занятый стол в выборе — не создаём.
  assert.equal(selectionProblem(by("10", "12"), r, 3), "Стол 12 занят — снимите его или выберите другой");
});

test("one table that does not fit: by size and by wishes", () => {
  const tables = [table("10", { maxGuests: 2 })];
  const r = rankTables(tables, [], q({ partySize: 3 }));
  assert.equal(r.unfit[0].reason, "small");
  assert.equal(selectionProblem(tables, r, 3), "Стол 10 не подходит — выберите другой или добавьте ещё столы");
});

test("rows grouped by hall in hall order, empty halls dropped", () => {
  const rows = [
    { table: table("1", { hallId: "big" }) },
    { table: table("10", { hallId: "small" }) },
    { table: table("2", { hallId: "big" }) },
  ];
  const halls = [
    { id: "small", name: "Малый зал", sortOrder: 2 },
    { id: "big", name: "Большой зал", sortOrder: 1 },
    { id: "empty", name: "Терраса", sortOrder: 0 },
  ];
  const g = groupByHall(rows, halls);
  assert.deepEqual(g.map((x) => [x.hall.name, x.rows.map((r) => r.table.code)]), [["Большой зал", ["1", "2"]], ["Малый зал", ["10"]]]);
  assert.deepEqual(groupByHall([], halls), []);
});

test("re-entering step «Стол»: one table that no longer fits is replaced by the best one", () => {
  const tables = [table("1", { maxGuests: 4, comfortGuests: 4 }), table("2", { maxGuests: 8, comfortGuests: 6 }), table("3", { maxGuests: 8, comfortGuests: 6 })];
  const r6 = rankTables(tables, [], q({ partySize: 6 }));
  // Стол 1 стал мал — берём лучший подходящий, как раньше.
  assert.deepEqual(reentrySelection(["t1"], r6), ["t2"]);
  // Подходящий стол остаётся.
  assert.deepEqual(reentrySelection(["t2"], r6), ["t2"]);
  // Несколько столов (мероприятие) — выбор хостес не трогаем, снимаются только занятые.
  assert.deepEqual(reentrySelection(["t1", "t3"], r6), ["t1", "t3"]);
  const busy = rankTables(tables, [res("x", ["t3"], 20 * 60, 60)], q({ partySize: 6 }));
  assert.deepEqual(reentrySelection(["t1", "t3"], busy), ["t1"]);
  assert.deepEqual(reentrySelection([], r6), ["t2"]);
});
