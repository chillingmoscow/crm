import { test } from "node:test";
import assert from "node:assert/strict";
import {
  extendBase, extendOptions, moveRanking, nextOnTables, seatedSummary, updateInput, type EditValue,
} from "./mini-card.ts";
import type { HallReservation, HallTable } from "./types.ts";

const table = (code: string, over: Partial<HallTable> = {}): HallTable => ({
  id: `t${code}`, hallId: "h1", code, name: `Стол ${code}`, minGuests: 1, maxGuests: 4, console: null,
  isVip: false, vipHourPrice: null, sortOrder: Number(code) || 0, closedToday: false, archived: false, ...over,
});
const res = (id: string, over: Partial<HallReservation> = {}): HallReservation => ({
  id, revision: 1, tableIds: ["t1"], guestId: "g", startMin: 20 * 60, durationMin: 150, partySize: 2,
  state: "booked", confirmed: true, arrivedMin: null, finishedMin: null, channel: "call", lateMin: null, ...over,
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
  assert.equal(over.line, "+0:20 сверх брони");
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
  assert.deepEqual(out.fit.map((f) => f.table.code), ["2"]);
  assert.deepEqual(out.unfit.map((u) => [u.table.code, u.reason]), [["3", "busy"], ["4", "small"]]);
  // Засиделись до 22:40: стол нужен с «сейчас»; бронь стола 3 в 21:00 уже идёт — занят.
  const late = moveRanking(tables, rs, r, 22 * 60 + 40);
  assert.deepEqual(late.fit.map((f) => f.table.code), ["2"]);
  // Стол, за которым засиделись другие гости, занят и сейчас.
  const over = res("o", { tableIds: ["t2"], state: "seated", startMin: 17 * 60, arrivedMin: 17 * 60, durationMin: 120 });
  const busy = moveRanking(tables, [r, over, rs[2]], r, 20 * 60 + 30);
  assert.deepEqual(busy.unfit.map((u) => [u.table.code, u.reason]), [["2", "busy"], ["3", "busy"], ["4", "small"]]);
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
  assert.deepEqual(seatedMove.unfit.map((u) => [u.table.code, u.reason]), [["2", "busy"]]);
  assert.deepEqual(seatedMove.unfit[0].busy, { reservationId: "e", from: 20 * 60 + 15, to: 23 * 60, overstay: false });

  // Бронь на 20:00, гости опаздывают, сейчас 20:30. Стол 3: гости ушли в 20:15 — свободен.
  const late = res("b", { startMin: 20 * 60, durationMin: 120, tableIds: ["t1"],
    stints: [{ tableId: "t1", fromMin: 20 * 60, toMin: 22 * 60, current: true }] });
  const left = res("f", { tableIds: ["t3"], state: "finished", startMin: 18 * 60, arrivedMin: 18 * 60, finishedMin: 20 * 60 + 15, durationMin: 180,
    stints: [{ tableId: "t3", fromMin: 18 * 60, toMin: 20 * 60 + 15, current: true }] });
  const bookedMove = moveRanking(tables, [late, left, early], late, 20 * 60 + 30);
  assert.deepEqual(bookedMove.fit.map((f) => f.table.code), ["3"]);
  // …а стол 2, где гости уже сидят раньше своей брони, — занят.
  assert.deepEqual(bookedMove.unfit.map((u) => [u.table.code, u.reason]), [["2", "busy"]]);
});

test("overstaying guests: the table is busy now, shown without a made-up end", () => {
  const tables = [table("1"), table("9")];
  const r = res("r", { state: "seated", startMin: 19 * 60, arrivedMin: 19 * 60, durationMin: 180 });
  const over = res("o", { tableIds: ["t9"], state: "seated", startMin: 14 * 60 + 36, arrivedMin: 14 * 60 + 36, durationMin: 120,
    stints: [{ tableId: "t9", fromMin: 14 * 60 + 36, toMin: 16 * 60 + 36, current: true }] });
  const out = moveRanking(tables, [r, over], r, 17 * 60 + 58);
  assert.deepEqual(out.unfit.map((u) => u.busy), [{ reservationId: "o", from: 14 * 60 + 36, to: 17 * 60 + 58, overstay: true }]);
});
