import { test } from "node:test";
import assert from "node:assert/strict";
import { sharedAt, sharedSeatQuestion } from "./shared-seat.ts";
import type { HallReservation } from "./types.ts";

const res = (id: string, over: Partial<HallReservation> = {}): HallReservation => ({
  id, revision: 1, tableIds: ["t2"], guestId: null, startMin: 18 * 60, durationMin: 120, partySize: 2,
  state: "booked", confirmed: true, arrivedMin: null, finishedMin: null, channel: "call", ...over,
});
const T = { id: "t2", code: "2" };
const NAMES: Record<string, string> = { a: "Анна", b: "Борис" };
const name = (r: HallReservation) => NAMES[r.id] ?? null;

test("question: seated parties and a held table, in plain words", () => {
  assert.equal(sharedSeatQuestion([{ code: "2", seated: ["Анна"], heldAt: null }]), "Стол 2: уже сидят Анна. Всё равно посадить?");
  assert.equal(sharedSeatQuestion([{ code: "2", seated: [], heldAt: "18:00" }]), "Стол 2 держит резерв на 18:00. Всё равно посадить?");
  assert.equal(
    sharedSeatQuestion([{ code: "2", seated: ["Анна", "Борис"], heldAt: "21:00" }, { code: "3", seated: [], heldAt: null }], "пересадить"),
    "Стол 2: уже сидят Анна, Борис. Стол 2 держит резерв на 21:00. Всё равно пересадить?",
  );
  assert.equal(sharedSeatQuestion([{ code: "2", seated: [], heldAt: null }]), null);
  assert.equal(sharedSeatQuestion([]), null);
});

test("who is at the table: seated by arrival, nameless as «гости», own reservation left out", () => {
  const rs = [
    res("b", { state: "seated", startMin: 19 * 60, arrivedMin: 19 * 60 }),
    res("a", { state: "seated", arrivedMin: 18 * 60 }),
    res("x", { state: "seated", arrivedMin: 19 * 60 + 5 }),
    res("me", { state: "seated", arrivedMin: 17 * 60 }),
    res("f", { state: "finished", arrivedMin: 15 * 60, finishedMin: 16 * 60 }),
    res("o", { state: "seated", tableIds: ["t9"] }),
  ];
  assert.deepEqual(sharedAt(T, rs, 19 * 60 + 30, name, { excludeId: "me" }), { code: "2", seated: ["Анна", "Борис", "гости"], heldAt: null });
});

test("held: a booking within 30 minutes, or before the guests would leave", () => {
  const later = res("l", { startMin: 21 * 60 });
  assert.equal(sharedAt(T, [later], 20 * 60, name).heldAt, null);
  assert.equal(sharedAt(T, [later], 20 * 60 + 31, name).heldAt, "21:00");
  assert.equal(sharedAt(T, [later], 20 * 60, name, { untilMin: 22 * 60 }).heldAt, "21:00");
  // Уже ждут (опаздывают) — тоже держит; время резерва вышло — нет.
  assert.equal(sharedAt(T, [later], 21 * 60 + 20, name).heldAt, "21:00");
  assert.equal(sharedAt(T, [later], 23 * 60 + 1, name).heldAt, null);
});
