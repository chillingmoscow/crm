import { test } from "node:test";
import assert from "node:assert/strict";
import {
  departureWindow, editOccupancy, editPeriodFor, extendBase, extendOptions, moveRanking, nextOnTables, rebaseEdit, seatedSummary, updateInput, type EditValue,
} from "./mini-card.ts";
import { rankTables, shiftDayMinutes } from "./booking.ts";
import type { HallReservation, HallTable } from "./types.ts";

const table = (code: string, over: Partial<HallTable> = {}): HallTable => ({
  id: `t${code}`, hallId: "h1", code, name: `Стол ${code}`, comfortGuests: 4, maxGuests: 4, seatingNote: null, description: null, console: null,
  isVip: false, vipHourPrice: null, sortOrder: Number(code) || 0, closedToday: false, archived: false, ...over,
});
const res = (id: string, over: Partial<HallReservation> = {}): HallReservation => ({
  id, revision: 1, tableIds: ["t1"], guestId: "g", startMin: 20 * 60, durationMin: 150, partySize: 2,
  state: "booked", confirmed: true, arrivedMin: null, finishedMin: null, channel: "call", ...over,
});

test("seated summary: timer from arrival, booking length and arrival time, bar tone", () => {
  const r = res("r", { state: "seated", startMin: 19 * 60 + 30, arrivedMin: 19 * 60 + 34, durationMin: 150 });
  const s = seatedSummary(r, 20 * 60 + 57);
  assert.equal(s.elapsed, "1:23");
  assert.equal(s.line, "из 2:30 · пришли в 19:34");
  assert.equal(s.tone, "normal");
  assert.equal(seatedSummary(r, 21 * 60 + 50).tone, "warning"); // 10 минут до конца
  const over = seatedSummary(r, 22 * 60 + 20);
  assert.equal(over.tone, "danger");
  assert.equal(over.line, "+0:20 сверх резерва");
  assert.equal(over.progress, 1);
});

test("next booking on the same tables after this one", () => {
  const r = res("r", { tableIds: ["t1", "t2"], startMin: 18 * 60 });
  const rs = [
    r,
    res("a", { tableIds: ["t3"], startMin: 21 * 60 }),
    res("b", { tableIds: ["t2"], startMin: 23 * 60 }),
    res("c", { tableIds: ["t1"], startMin: 22 * 60 }),
    res("d", { tableIds: ["t1"], startMin: 21 * 60, state: "cancelled" }),
    res("e", { tableIds: ["t1"], startMin: 16 * 60 }),
  ];
  assert.equal(nextOnTables(r, rs)?.id, "c");
  assert.equal(nextOnTables(res("x", { tableIds: ["t9"] }), rs), null);
});

test("extend options stop at what the database accepts", () => {
  assert.deepEqual(extendOptions(res("r", { durationMin: 150 })).map((o) => [o.label, o.durationMin]), [["+30 мин", 180], ["+1 ч", 210]]);
  assert.deepEqual(extendOptions(res("r", { durationMin: 860 })).map((o) => o.durationMin), [890]);
  assert.deepEqual(extendOptions(res("r", { durationMin: 900 })), []);
});

test("extend after an overstay counts from now, not from the booked end", () => {
  const r = res("r", { state: "seated", startMin: 18 * 60, arrivedMin: 18 * 60, durationMin: 120 });
  // Бронь до 20:00, сейчас 21:20: «+30 мин» — до 21:50, а не до 20:30 (в прошлом).
  assert.equal(extendBase(r, 21 * 60 + 20), 21 * 60 + 20);
  assert.deepEqual(extendOptions(r, 21 * 60 + 20).map((o) => r.startMin + o.durationMin), [21 * 60 + 50, 22 * 60 + 20]);
  // До конца брони — от конца брони.
  assert.deepEqual(extendOptions(r, 19 * 60).map((o) => o.durationMin), [150, 180]);
  // Бронь (ещё не пришли) — всегда от конца.
  assert.equal(extendBase(res("b", { durationMin: 120, startMin: 18 * 60 }), 21 * 60), 20 * 60);
});

test("move seated guests: new tables are checked from now, so a table freed during their stay is offered", () => {
  const tables = [table("1"), table("2"), table("3"), table("4", { maxGuests: 2 })];
  const r = res("r", { state: "seated", startMin: 19 * 60, arrivedMin: 19 * 60, durationMin: 180, partySize: 3 });
  const rs = [
    r,
    // Стол 2: гости сидели 18:00–20:00 и ушли; пересаживаем в 20:30 — стол подходит.
    res("f", { tableIds: ["t2"], state: "finished", startMin: 18 * 60, arrivedMin: 18 * 60, finishedMin: 20 * 60, durationMin: 180 }),
    // Стол 3: бронь в 21:00 — до конца нашей (22:00), не подходит.
    res("n", { tableIds: ["t3"], startMin: 21 * 60 }),
  ];
  const out = moveRanking(tables, rs, r, 20 * 60 + 30);
  assert.deepEqual(out.fit.map((f) => [f.table.code, !!f.shared]), [["2", false], ["3", true]]);
  assert.deepEqual(out.unfit.map((u) => [u.table.code, u.reason]), [["4", "small"]]);
  // Засиделись до 22:40: стол нужен с «сейчас»; бронь стола 3 в 21:00 уже идёт — только вместе.
  const late = moveRanking(tables, rs, r, 22 * 60 + 40);
  assert.deepEqual(late.fit.map((f) => [f.table.code, !!f.shared]), [["2", false], ["3", true]]);
  // Стол, за которым засиделись другие гости, занят и сейчас.
  const over = res("o", { tableIds: ["t2"], state: "seated", startMin: 17 * 60, arrivedMin: 17 * 60, durationMin: 120 });
  const busy = moveRanking(tables, [r, over, rs[2]], r, 20 * 60 + 30);
  // 499: сидящих можно подсадить и туда — занятые столы в конце списка с пометкой `shared`.
  assert.deepEqual(busy.fit.map((f) => [f.table.code, !!f.shared]), [["2", true], ["3", true]]);
  assert.deepEqual(busy.unfit.map((u) => [u.table.code, u.reason]), [["4", "small"]]);
  // Бронь (ещё не пришли) — на всё её время.
  const booked = res("b", { startMin: 21 * 60 + 30, durationMin: 120, partySize: 2 });
  assert.deepEqual(moveRanking(tables, [booked, ...rs.slice(1)], booked, 17 * 60).unfit.map((u) => [u.table.code, u.reason]), [["3", "busy"]]);
});

test("update input carries only what changed; time goes with its business date", () => {
  const before: EditValue = { date: "2026-11-28", startMin: 20 * 60, durationMin: 180, partySize: 2, tableIds: ["t1"], console: false, vip: false };
  assert.deepEqual(updateInput(before, { ...before }, "Europe/Moscow"), {});
  assert.deepEqual(updateInput(before, { ...before, startMin: 21 * 60 }, "Europe/Moscow"), {
    startsAt: "2026-11-28T18:00:00.000Z", businessDate: "2026-11-28",
  });
  assert.deepEqual(updateInput(before, { ...before, tableIds: ["t3", "t2"], partySize: 5, durationMin: 240 }, "Europe/Moscow"), {
    durationMin: 240, partySize: 5, tableIds: ["t2", "t3"],
  });
  assert.deepEqual(updateInput(before, { ...before, tableIds: ["t1"] }, "Europe/Moscow"), {});
  assert.deepEqual(updateInput(before, { ...before, console: true }, "Europe/Moscow", "ps4"), { wants: { console: "ps4" } });
  assert.deepEqual(updateInput({ ...before, vip: true }, before, "Europe/Moscow"), { wants: null });
});

test("move picker counts other tables the way the database does (stints)", () => {
  const tables = [table("1"), table("2"), table("3")];
  // Наши сидят за столом 1 с 19:00 до 21:00; сейчас 20:30.
  const r = res("r", { state: "seated", startMin: 19 * 60, arrivedMin: 19 * 60, durationMin: 120,
    stints: [{ tableId: "t1", fromMin: 19 * 60, toMin: 21 * 60, current: true }] });
  // Стол 2: гостей посадили в 20:15 раньше их брони на 21:00 — база держит стол с прихода.
  const early = res("e", { tableIds: ["t2"], state: "seated", startMin: 21 * 60, arrivedMin: 20 * 60 + 15, durationMin: 120,
    stints: [{ tableId: "t2", fromMin: 20 * 60 + 15, toMin: 23 * 60, current: true }] });
  const seatedMove = moveRanking(tables, [r, early], r, 20 * 60 + 30);
  const shared = seatedMove.fit.find((f) => f.shared)!;
  assert.equal(shared.table.code, "2");
  assert.deepEqual(shared.shared, { reservationId: "e", from: 20 * 60 + 15, to: 23 * 60, overstay: false });
  // У занятого стола видно, когда на нём следующий резерв.
  const next = res("n2", { tableIds: ["t2"], startMin: 23 * 60 });
  assert.equal(moveRanking(tables, [r, early, next], r, 20 * 60 + 30).fit.find((f) => f.shared)!.nextStartMin, 23 * 60);

  // Бронь на 20:00, гости опаздывают, сейчас 20:30. Стол 3: гости ушли в 20:15 — свободен.
  const late = res("b", { startMin: 20 * 60, durationMin: 120, tableIds: ["t1"],
    stints: [{ tableId: "t1", fromMin: 20 * 60, toMin: 22 * 60, current: true }] });
  const left = res("f", { tableIds: ["t3"], state: "finished", startMin: 18 * 60, arrivedMin: 18 * 60, finishedMin: 20 * 60 + 15, durationMin: 180,
    stints: [{ tableId: "t3", fromMin: 18 * 60, toMin: 20 * 60 + 15, current: true }] });
  const bookedMove = moveRanking(tables, [late, left, early], late, 20 * 60 + 30);
  assert.deepEqual(bookedMove.fit.map((f) => f.table.code), ["3"]);
  // …а стол 2, где гости уже сидят раньше своей брони, — занят (резерв туда не переносят).
  assert.deepEqual(bookedMove.unfit.map((u) => [u.table.code, u.reason]), [["2", "busy"]]);
});

test("overstaying guests: the table is busy now, shown without a made-up end", () => {
  const tables = [table("1"), table("9")];
  const r = res("r", { state: "seated", startMin: 16 * 60, arrivedMin: 16 * 60, durationMin: 180 });
  const over = res("o", { tableIds: ["t9"], state: "seated", startMin: 14 * 60 + 36, arrivedMin: 14 * 60 + 36, durationMin: 120,
    stints: [{ tableId: "t9", fromMin: 14 * 60 + 36, toMin: 16 * 60 + 36, current: true }] });
  const out = moveRanking(tables, [r, over], r, 17 * 60 + 58);
  assert.deepEqual(out.fit.map((f) => f.shared), [{ reservationId: "o", from: 14 * 60 + 36, to: 17 * 60 + 58, overstay: true }]);
});

test("moved overstaying guests still hold their new table (stint reported up to now)", () => {
  const tables = [table("1"), table("2")];
  const r = res("r", { state: "seated", startMin: 17 * 60, arrivedMin: 17 * 60, durationMin: 120 });
  // Засиделись до 18:00, их пересадили за стол 2 в 18:00: база отдаёт строку [18:00, «сейчас»).
  const moved = res("o", { tableIds: ["t2"], state: "seated", startMin: 15 * 60, arrivedMin: 15 * 60, durationMin: 120,
    stints: [{ tableId: "t2", fromMin: 18 * 60, toMin: 18 * 60, current: true, overstay: true }], tableSinceMin: { t2: 18 * 60 } });
  const out = moveRanking(tables, [r, moved], r, 18 * 60);
  assert.deepEqual(out.fit.map((f) => [f.table.code, f.shared?.overstay]), [["2", true]]);
});

test("edit: kept tables keep their period, new tables are taken from now", () => {
  const tables = [table("1"), table("2")];
  // Бронь 18:00–20:00 за столом 1, сейчас 20:30; продлевают до 21:00.
  const r = res("r", { startMin: 18 * 60, durationMin: 120, tableIds: ["t1"],
    stints: [{ tableId: "t1", fromMin: 18 * 60, toMin: 20 * 60, current: true }], tableSinceMin: { t1: null } });
  // За столом 1 между ними посидели гости без брони 20:05–20:25 — база откажет на прежнем столе.
  const walk = res("w", { tableIds: ["t1"], state: "finished", channel: "walk_in", startMin: 20 * 60 + 5, arrivedMin: 20 * 60 + 5,
    finishedMin: 20 * 60 + 25, durationMin: 60, stints: [{ tableId: "t1", fromMin: 20 * 60 + 5, toMin: 20 * 60 + 25, current: true }] });
  // За столом 2 гости ушли в 20:20 — новый стол берётся с 20:30, он подходит.
  const left = res("f", { tableIds: ["t2"], state: "finished", startMin: 19 * 60, arrivedMin: 19 * 60, finishedMin: 20 * 60 + 20, durationMin: 120,
    stints: [{ tableId: "t2", fromMin: 19 * 60, toMin: 20 * 60 + 20, current: true }] });
  const periodFor = editPeriodFor(r, { startMin: 18 * 60, durationMin: 180 }, 20 * 60 + 30);
  assert.deepEqual(periodFor("t1"), { startMin: 18 * 60, endMin: 21 * 60 });
  assert.deepEqual(periodFor("t2"), { startMin: 20 * 60 + 30, endMin: 21 * 60 });
  const ranking = rankTables(tables, [walk, left], {
    startMin: 18 * 60, durationMin: 180, partySize: 2, console: false, vip: false, nowMin: 20 * 60 + 30, periodFor,
  });
  assert.deepEqual(ranking.fit.map((f) => f.table.code), ["2"]);
  assert.deepEqual(ranking.unfit.map((u) => [u.table.code, u.reason]), [["1", "busy"]]);
});

test("overstay comes from the server: a lagging device clock does not invent an end", () => {
  const tables = [table("1"), table("9")];
  const r = res("r", { state: "seated", startMin: 16 * 60, arrivedMin: 16 * 60, durationMin: 180 });
  // База в 18:00 отдала засидевшихся до своего «сейчас» (18:00); часы устройства — 17:58.
  const over = res("o", { tableIds: ["t9"], state: "seated", startMin: 14 * 60, arrivedMin: 14 * 60, durationMin: 120,
    stints: [{ tableId: "t9", fromMin: 14 * 60, toMin: 18 * 60, current: true, overstay: true }] });
  const out = moveRanking(tables, [r, over], r, 17 * 60 + 58);
  assert.deepEqual(out.fit.map((f) => f.shared), [{ reservationId: "o", from: 14 * 60, to: 18 * 60, overstay: true }]);
});

test("edit to another day: kept tables keep their since as the same moment", () => {
  // Бронь сегодня 18:00–20:00 за столом 1; стол взят правкой сегодня в 15:00 (since 900).
  const r = res("r", { startMin: 18 * 60, durationMin: 120, tableIds: ["t1"],
    stints: [{ tableId: "t1", fromMin: 18 * 60, toMin: 20 * 60, current: true }], tableSinceMin: { t1: 15 * 60 } });
  // Переносят на завтра 13:00–15:00: since (сегодня 15:00) раньше начала — стол
  // проверяется на [13:00, 15:00) завтра, как в базе, а не как пустой [15:00, 15:00).
  const shift = (m: number) => shiftDayMinutes(m, "2026-11-28", "2026-11-29");
  const periodFor = editPeriodFor(r, { startMin: 13 * 60, durationMin: 120 }, 0, shift);
  assert.deepEqual(periodFor("t1"), { startMin: 13 * 60, endMin: 15 * 60 });
  const tomorrow = res("x", { tableIds: ["t1"], startMin: 14 * 60, durationMin: 120 });
  const ranking = rankTables([table("1"), table("2")], [tomorrow], {
    startMin: 13 * 60, durationMin: 120, partySize: 2, console: false, vip: false, nowMin: 0, periodFor,
  });
  assert.deepEqual(ranking.unfit.map((u) => [u.table.code, u.reason]), [["1", "busy"]]);
  // Тот же день: since 15:00 при начале 13:00 — стол держится с 15:00.
  assert.deepEqual(editPeriodFor(r, { startMin: 13 * 60, durationMin: 180 }, 12 * 60)("t1"), { startMin: 15 * 60, endMin: 16 * 60 });
});

test("edit: a kept table with an empty period still keeps its since", () => {
  // Бронь 18:00–20:00 пересадили за стол 2 в 20:30 (после конца): период пустой,
  // в stints строки нет, но since приходит отдельно. Продлевают до 22:00.
  const r = res("r", { startMin: 18 * 60, durationMin: 120, tableIds: ["t2"], stints: [], tableSinceMin: { t2: 20 * 60 + 30 } });
  assert.deepEqual(editPeriodFor(r, { startMin: 18 * 60, durationMin: 240 }, 20 * 60 + 40)("t2"), { startMin: 20 * 60 + 30, endMin: 22 * 60 });
});

test("edit after someone else's change: keeps what the hostess edited, takes the live rest, says what changed", () => {
  const base: EditValue = { date: "2026-11-28", startMin: 1200, durationMin: 120, partySize: 2, tableIds: ["t1"], console: false, vip: false };
  // Хостес поменяла гостей (4) и время (20:30); на другом устройстве — продолжительность и стол.
  const draft = { ...base, startMin: 1230, partySize: 4 };
  const live: EditValue = { ...base, durationMin: 180, tableIds: ["t2"] };
  const { value, taken, kept } = rebaseEdit(base, draft, live);
  assert.deepEqual(value, { ...base, startMin: 1230, partySize: 4, durationMin: 180, tableIds: ["t2"] });
  assert.deepEqual(taken, ["duration", "tables"]);
  assert.deepEqual(kept, []);
  // Сохранение — от живой брони: уходят только поля хостес.
  assert.deepEqual(Object.keys(updateInput(live, { ...value, startMin: 1230 }, "Europe/Moscow")).sort(), ["businessDate", "partySize", "startsAt"]);
});

test("edit after someone else's change of the same field: the hostess's value wins", () => {
  const base: EditValue = { date: "2026-11-28", startMin: 1200, durationMin: 120, partySize: 2, tableIds: ["t1"], console: false, vip: false };
  const { value, taken, kept } = rebaseEdit(base, { ...base, partySize: 5 }, { ...base, partySize: 3, vip: true });
  assert.equal(value.partySize, 5);
  assert.equal(value.vip, true, "untouched wants come from the live booking");
  // Подсказка не называет число гостей «как сейчас в брони»: там осталось значение хостес.
  assert.deepEqual(taken, ["wants"]);
  assert.deepEqual(kept, ["party"]);
  // Время ещё не выбрано (стёрли) — это правка хостес, живое время его не подменяет.
  assert.equal(rebaseEdit(base, { ...base, startMin: null }, { ...base, startMin: 1260 }).value.startMin, null);
});

test("edit: both sides changed a field to the same value - not a conflict", () => {
  const base: EditValue = { date: "2026-11-28", startMin: 1200, durationMin: 120, partySize: 2, tableIds: ["t1"], console: false, vip: false };
  const r = rebaseEdit(base, { ...base, partySize: 4, vip: true }, { ...base, partySize: 4, vip: false, durationMin: 150 });
  assert.equal(r.value.partySize, 4);
  assert.deepEqual(r.kept, [], "согласие не попадает в «оставлено ваше»");
  assert.deepEqual(r.taken, ["duration"]);
  // Разные значения по-прежнему конфликт.
  assert.deepEqual(rebaseEdit(base, { ...base, partySize: 4 }, { ...base, partySize: 3 }).kept, ["party"]);
});

test("departure window: from arrival (or the move to this table) to now or the end of the business day, default — end of booking", () => {
  // Вчера: пришли в 20:10, бронь 20:00–22:00; «сейчас» — следующее утро 11:00 (2100), день с 9:00.
  const r = res("r", { state: "seated", startMin: 1200, arrivedMin: 1210, durationMin: 120 });
  const w = departureWindow(r, 2100, 9)!;
  assert.equal(w.min, 1210);
  assert.equal(w.max, 9 * 60 + 1439); // 08:59 — последняя минута того рабочего дня
  assert.equal(w.initial, 1320);
  assert.equal(w.options[0].value, 1210);
  assert.equal(w.options[0].hint, "пришли");
  assert.equal(w.options.find((o) => o.value === 1320)?.hint, "конец резерва");
  assert.ok(w.options.every((o, i, a) => i === 0 || o.value > a[i - 1].value));
  assert.equal(w.parse("0130"), 1530);
  assert.equal(w.parse("2000"), null); // раньше прихода
  assert.equal(w.parse("0930"), null); // это уже следующий рабочий день
  // Пересадили за этот стол в 21:00 — раньше уйти отсюда не могли.
  const moved = { ...r, tableSinceMin: { t1: 1260 } };
  assert.equal(departureWindow(moved, 2100, 9)!.min, 1260);
  // Конец брони ещё не наступил по «сейчас» — по умолчанию «сейчас».
  assert.equal(departureWindow(r, 1300, 9)!.initial, 1300);
  // Закрыть можно только сидящих.
  assert.equal(departureWindow(res("b"), 2100, 9), null);
});

test("edit: guests sharing the table do not block saving what does not take new time or table", () => {
  const r = res("r", { startMin: 20 * 60, durationMin: 120 });
  const walk = res("w", { state: "seated", startMin: 19 * 60, arrivedMin: 19 * 60 });
  const other = res("o", { tableIds: ["t2"], state: "seated", startMin: 19 * 60, arrivedMin: 19 * 60 });
  const booked = res("b", { startMin: 23 * 60 });
  const rs = [r, walk, other, booked];
  const same = { startMin: 20 * 60, durationMin: 120 };
  assert.deepEqual(editOccupancy(r, rs, same).map((x) => x.id), ["o", "b"]);
  // Новое время — поверх сидящих нельзя, как новый резерв.
  assert.deepEqual(editOccupancy(r, rs, { startMin: 21 * 60, durationMin: 120 }).map((x) => x.id), ["w", "o", "b"]);
  // Компания на двух столах, один из них — наш: за вторым она по-прежнему мешает.
  const wide = res("two", { tableIds: ["t1", "t2"], state: "seated", startMin: 19 * 60, arrivedMin: 19 * 60,
    stints: [{ tableId: "t1", fromMin: 19 * 60, toMin: 21 * 60, current: true }, { tableId: "t2", fromMin: 19 * 60, toMin: 21 * 60, current: true }] });
  const kept = editOccupancy(r, [r, wide], same);
  assert.deepEqual(kept.map((x) => [x.id, x.tableIds, x.stints?.map((s) => s.tableId)]), [["two", ["t2"], ["t2"]]]);
  // Сидящим продлевают и меняют сведения — соседи не мешают.
  const mine = res("m", { state: "seated", startMin: 20 * 60, arrivedMin: 20 * 60 });
  assert.deepEqual(editOccupancy(mine, [mine, walk, booked], same), []);
});
