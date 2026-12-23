import { test } from "node:test";
import assert from "node:assert/strict";
import { doneCount, doneToggleLabel, listGroup, reservationBadge, reservationRows } from "./reservations.ts";
import type { HallReservation } from "./types.ts";

const res = (extra: Partial<HallReservation> = {}): HallReservation => ({
  id: "r", revision: 1, tableIds: ["t1"], guestId: null, startMin: 1230, durationMin: 120,
  partySize: 2, state: "booked", confirmed: true, arrivedMin: null, finishedMin: null,
  channel: "call", ...extra,
});

test("rows: seated, then waiting, then finished and cancelled; by start inside a group", () => {
  const rs = [
    res({ id: "c", state: "cancelled", startMin: 1000 }),
    res({ id: "b2", startMin: 1400 }),
    res({ id: "s", state: "seated", startMin: 1100 }),
    res({ id: "f", state: "finished", startMin: 900 }),
    res({ id: "b1", startMin: 1300 }),
    res({ id: "n", state: "no_show", startMin: 950 }),
  ];
  assert.deepEqual(reservationRows(rs).map((r) => r.id), ["s", "b1", "b2", "f", "n", "c"]);
  assert.deepEqual(reservationRows(rs).map(listGroup), ["now", "waiting", "waiting", "closed", "closed", "closed"]);
});

test("badge: booked today follows the card statuses, later ones show confirmation", () => {
  assert.deepEqual(reservationBadge(res({ startMin: 1200 }), [], 1215, true), { label: "Опаздывают 15 мин", tone: "warning" });
  assert.deepEqual(reservationBadge(res({ startMin: 1230 }), [], 1215, true), { label: "Скоро придут", tone: "info" });
  assert.deepEqual(reservationBadge(res({ startMin: 1400 }), [], 1215, true), { label: "Подтверждена", tone: "info" });
  assert.deepEqual(reservationBadge(res({ startMin: 1400, confirmed: false }), [], 1215, true), { label: "Ждёт подтверждения", tone: "neutral" });
  // Другой день: «сейчас» не применяется.
  assert.deepEqual(reservationBadge(res({ startMin: 1200 }), [], 1215, false), { label: "Подтверждена", tone: "info" });
});

test("badge: seated ending only with a next booking on one of its tables", () => {
  const seated = res({ id: "s", state: "seated", startMin: 1100, arrivedMin: 1100, durationMin: 120, tableIds: ["t1", "t2"] }); // конец 1220
  assert.equal(reservationBadge(seated, [seated], 1210, true).label, "Сидят");
  const next = res({ id: "n", startMin: 1240, tableIds: ["t2"] });
  assert.deepEqual(reservationBadge(seated, [seated, next], 1210, true), { label: "Заканчивают", tone: "warning" });
  // Время вышло: красным — только когда стол уже нужен следующим.
  assert.deepEqual(reservationBadge(seated, [seated], 1250, true), { label: "Время вышло", tone: "warning" });
  assert.deepEqual(reservationBadge(seated, [seated, next], 1224, true), { label: "Время вышло", tone: "warning" });
  assert.deepEqual(reservationBadge(seated, [seated, next], 1225, true), { label: "Время вышло", tone: "danger" });
  assert.equal(reservationBadge(seated, [seated], 1250, false).label, "Сидят");
});

test("badge: closed states", () => {
  assert.equal(reservationBadge(res({ state: "finished" }), [], 0, true).label, "Завершена");
  assert.equal(reservationBadge(res({ state: "cancelled" }), [], 0, true).label, "Отменена");
  assert.equal(reservationBadge(res({ state: "no_show" }), [], 0, true).label, "Не пришли");
});

test("badge: past day shows waiting and seated as left unclosed", () => {
  assert.deepEqual(reservationBadge(res({ startMin: 1200 }), [], 2900, false, true), { label: "Ждём — не закрыто", tone: "warning" });
  assert.deepEqual(
    reservationBadge(res({ state: "seated", startMin: 1200, arrivedMin: 1200 }), [], 2900, false, true),
    { label: "Сидят — стол не закрыт", tone: "warning" },
  );
  assert.deepEqual(reservationBadge(res({ state: "no_show" }), [], 2900, false, true), { label: "Не пришли", tone: "neutral" });
  // Будущий день — без изменений.
  assert.equal(reservationBadge(res({ startMin: 1200 }), [], -200, false).label, "Подтверждена");
});

test("badge: today, a seating carried over from a past day is unclosed", () => {
  const carried = res({ state: "seated", startMin: -120, arrivedMin: -115, carriedFrom: "2026-11-28" });
  assert.deepEqual(reservationBadge(carried, [carried], 1215, true), { label: "Сидят — стол не закрыт", tone: "warning" });
});

test("list filter: done reservations are hidden unless asked", async () => {
  const { listVisible, isDoneReservation } = await import("./reservations.ts");
  const rs = ["booked", "seated", "finished", "cancelled", "no_show"].map((state) => ({ state })) as { state: never }[];
  assert.deepEqual(listVisible(rs, false).map((r) => r.state), ["booked", "seated"]);
  assert.equal(listVisible(rs, true).length, 5);
  assert.equal(isDoneReservation({ state: "no_show" } as never), true);
});

test("done count: finished, cancelled and no-show; not booked or seated", () => {
  const states = ["booked", "seated", "finished", "cancelled", "no_show"] as const;
  assert.equal(doneCount(states.map((state) => res({ id: state, state }))), 3);
  assert.equal(doneCount([res(), res({ state: "seated" })]), 0);
});

test("done toggle: count in brackets", () => {
  assert.equal(doneToggleLabel(3), "Завершены и отмены (3)");
  // Включён, а показывать нечего — без «(0)».
  assert.equal(doneToggleLabel(0), "Завершены и отмены");
});

test("badge: no-show filled in by the cash register is marked", () => {
  const r = res({ state: "no_show", cashResolved: true });
  assert.equal(reservationBadge(r, [r], 0, false, true).label, "Не пришли (автоматически)");
});
