import { test } from "node:test";
import assert from "node:assert/strict";
import { canSwap, canUnseat, swapCandidates, swapLabel } from "./swap.ts";

const row = (id: string, over: Record<string, unknown> = {}) => ({
  id, state: "booked" as const, tableIds: [`t-${id}`], startMin: 600, channel: "call" as const, ...over,
});

test("кандидаты: другие ждущие и сидящие без общих столов, по времени", () => {
  const me = row("a", { tableIds: ["t1", "t2"] });
  const list = [
    row("late", { startMin: 900 }),
    row("early", { startMin: 500, state: "seated" }),
    row("shared", { tableIds: ["t2", "t9"] }),
    row("done", { state: "finished" }),
    row("cancelled", { state: "cancelled" }),
    row("past", { carriedFrom: "2026-12-18", state: "seated" }),
    row("notable", { tableIds: [] }),
    me,
  ];
  assert.deepEqual(swapCandidates(me, list as never).map((x: { id: string }) => x.id), ["early", "late"]);
});

test("менять можно ждущих и сидящих со столом", () => {
  assert.equal(canSwap(row("a")), true);
  assert.equal(canSwap(row("a", { state: "seated" })), true);
  assert.equal(canSwap(row("a", { state: "finished" })), false);
  assert.equal(canSwap(row("a", { tableIds: [] })), false);
  assert.equal(canSwap(row("a", { carriedFrom: "2026-12-18" })), false);
});

test("«Ещё не пришли» — только приход по резерву, отмеченный человеком", () => {
  assert.equal(canUnseat(row("a", { state: "seated" })), true);
  assert.equal(canUnseat(row("a")), false);
  assert.equal(canUnseat(row("a", { state: "seated", channel: "walk_in" })), false);
  assert.equal(canUnseat(row("a", { state: "seated", cash: { kind: "arrival", untouched: true, guestsUnknown: false } })), false);
  assert.equal(canUnseat(row("a", { state: "seated", carriedFrom: "2026-12-18" })), false);
});

test("подпись кнопки", () => {
  assert.equal(swapLabel(["3"], ["5", "6"]), "Поменять: 3 ↔ 5, 6");
});
