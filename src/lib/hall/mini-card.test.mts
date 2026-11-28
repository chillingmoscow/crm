import { test } from "node:test";
import assert from "node:assert/strict";
import {
  extendOptions, moveRanking, nextOnTables, periodsAsBusy, seatedSummary, updateInput, type EditValue,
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

test("busy periods as the database counts them: from arrival, finished until they left", () => {
  const out = periodsAsBusy([
    res("s", { state: "seated", startMin: 1200, arrivedMin: 1180, durationMin: 120 }),
    res("f", { state: "finished", startMin: 1080, arrivedMin: 1090, finishedMin: 1150, durationMin: 120 }),
    res("b"),
  ]);
  assert.deepEqual(out.map((r) => [r.id, r.state, r.startMin, r.durationMin]), [
    ["s", "seated", 1180, 140],
    ["f", "booked", 1090, 60],
    ["b", "booked", 1200, 150],
  ]);
});

test("move: other tables only, busy since arrival, a table used earlier tonight is not offered", () => {
  const tables = [table("1"), table("2"), table("3"), table("4", { maxGuests: 2 })];
  const r = res("r", { state: "seated", startMin: 19 * 60, arrivedMin: 19 * 60, durationMin: 180, partySize: 3 });
  const rs = [
    r,
    // Стол 2: гости ушли в 20:00 — по базе стол занят с 18:00 до 20:00, пересадка с 19:00 пересеклась бы.
    res("f", { tableIds: ["t2"], state: "finished", startMin: 18 * 60, arrivedMin: 18 * 60, finishedMin: 20 * 60, durationMin: 180 }),
    // Стол 3: бронь в 23:00 — после конца нашей (22:00).
    res("n", { tableIds: ["t3"], startMin: 23 * 60 }),
  ];
  const out = moveRanking(tables, rs, r, 20 * 60 + 30);
  assert.deepEqual(out.fit.map((f) => f.table.code), ["3"]);
  assert.deepEqual(out.unfit.map((u) => [u.table.code, u.reason]), [["2", "busy"], ["4", "small"]]);
  // Засиделись до 22:40: занятость — до «сейчас».
  const late = moveRanking(tables, [...rs, res("m", { tableIds: ["t3"], startMin: 22 * 60 + 30 })], r, 22 * 60 + 40);
  assert.equal(late.fit.length, 0);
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
