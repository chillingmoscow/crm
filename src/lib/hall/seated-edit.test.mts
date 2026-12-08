import { test } from "node:test";
import assert from "node:assert/strict";
import { leaveOptions, parseLeave, seatedEditInput, type SeatedEditSource } from "./seated-edit.ts";
import type { GuestHit } from "./map.ts";

const sitting = (over: Partial<SeatedEditSource> = {}): SeatedEditSource => ({
  startMin: 19 * 60, durationMin: 180, partySize: 2, guestId: "g1", wishes: null, ...over,
});
const now = 20 * 60 + 5;
const picked = (id: string) => ({ kind: "existing" as const, guest: { id } as GuestHit });

test("nothing touched, or touched back to the same values — nothing to save", () => {
  assert.deepEqual(seatedEditInput(sitting(), {}), {});
  assert.deepEqual(
    seatedEditInput(sitting({ wishes: "торт" }), { party: 2, endMin: 22 * 60, guest: picked("g1"), wishes: " торт " }),
    {},
  );
});

test("only what the person changed is sent", () => {
  assert.deepEqual(seatedEditInput(sitting(), { party: 4 }), { partySize: 4 });
  assert.deepEqual(seatedEditInput(sitting(), { guest: picked("g2") }), { guest: { id: "g2" } });
  assert.deepEqual(seatedEditInput(sitting(), { wishes: "  без кальяна " }), { wishes: "без кальяна" });
  assert.deepEqual(seatedEditInput(sitting({ wishes: "торт" }), { wishes: "  " }), { wishes: null });
});

test("leaving earlier or later changes the duration, the start stays", () => {
  assert.deepEqual(seatedEditInput(sitting(), { endMin: 21 * 60 }), { durationMin: 120 });
  assert.deepEqual(seatedEditInput(sitting(), { endMin: 23 * 60 + 30 }), { durationMin: 270 });
});

test("leave times: half hours after now, not shorter than half an hour, up to 15 hours", () => {
  const options = leaveOptions(sitting(), now);
  assert.equal(options[0].value, 20 * 60 + 30);
  assert.equal(options[0].label, "20:30");
  assert.equal(options.at(-1)!.value, 19 * 60 + 900);
  // Только что сели в 20:05 — раньше 20:35 не уйти (полчаса), ближайший получас 21:00.
  assert.equal(leaveOptions(sitting({ startMin: now }), now)[0].value, 21 * 60);
});

test("the current end stays in the list even when it is off the half-hour grid or already passed", () => {
  const odd = leaveOptions(sitting({ startMin: 19 * 60 + 1 }), now);
  assert.ok(odd.some((o) => o.value === 22 * 60 + 1));
  assert.deepEqual([...odd].sort((a, b) => a.value - b.value), odd);
  const over = leaveOptions(sitting({ durationMin: 30 }), now);
  assert.equal(over[0].value, 19 * 60 + 30);
});

test("a typed leave time: after now, within the limits; past midnight belongs to this working day", () => {
  assert.equal(parseLeave("2145", sitting(), now, 9), 21 * 60 + 45);
  assert.equal(parseLeave("0030", sitting(), now, 9), 24 * 60 + 30);
  assert.equal(parseLeave("2000", sitting(), now, 9), null); // уже прошло
  assert.equal(parseLeave("2010", sitting({ startMin: now }), now, 9), null); // меньше получаса
  assert.equal(parseLeave("вечер", sitting(), now, 9), null);
});
