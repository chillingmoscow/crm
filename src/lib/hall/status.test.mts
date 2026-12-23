import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  reservationStatus, tableState, statusLabel, statusTone, lateNeedsChoice, recordedLateness, LATE_GRACE_MIN, fitsTable, reservationDisplaySpans, reservationTableIds,
} from "./status.ts";
import type { HallReservation, HallTable } from "./types.ts";

const table = (id: string, extra: Partial<HallTable> = {}): HallTable => ({
  id, hallId: "h", code: id, name: id, comfortGuests: 4, maxGuests: 4, seatingNote: null, description: null, console: null,
  isVip: false, vipHourPrice: null, sortOrder: 0, closedToday: false, archived: false, ...extra,
});
const res = (extra: Partial<HallReservation> = {}): HallReservation => ({
  id: "r", revision: 1, tableIds: ["t1"], guestId: null, startMin: 1230, durationMin: 120,
  partySize: 2, state: "booked", confirmed: true, arrivedMin: null, finishedMin: null,
  channel: "call", ...extra,
});

test("soon at 30 min", () => {
  assert.deepEqual(reservationStatus(res(), 1200, false), { status: "soon", minutes: 30 });
});
test("far booking is free", () => {
  assert.equal(reservationStatus(res(), 1100, false).status, "free");
});
test("due within 5 min", () => {
  assert.equal(reservationStatus(res(), 1233, false).status, "due");
});
test("before start is soon, not due", () => {
  assert.deepEqual(reservationStatus(res(), 1228, false), { status: "soon", minutes: 2 });
  assert.equal(reservationStatus(res(), 1230, false).status, "due");
});
test("late yellow at 5", () => {
  assert.deepEqual(reservationStatus(res(), 1235, false), { status: "late", minutes: 5 });
});
test("late red at 15", () => {
  assert.deepEqual(reservationStatus(res(), 1245, false), { status: "late_red", minutes: 15 });
});
test("noshow prompt at 30", () => {
  assert.deepEqual(reservationStatus(res(), 1260, false), { status: "noshow_prompt", minutes: 30 });
});
test("ending only with next booking", () => {
  const r = res({ state: "seated", arrivedMin: 1230 }); // конец 1350
  assert.equal(reservationStatus(r, 1340, true).status, "ending");
  assert.equal(reservationStatus(r, 1340, false).status, "seated");
});
test("over after end", () => {
  const r = res({ state: "seated", arrivedMin: 1230 });
  assert.deepEqual(reservationStatus(r, 1395, false), { status: "over", minutes: 45 });
});
test("cancelled table is free", () => {
  const ts = tableState(table("t1"), [res({ state: "cancelled" })], 1240);
  assert.equal(ts.status, "free");
  assert.equal(ts.next, null);
});
test("closed table", () => {
  assert.equal(tableState(table("t1", { closedToday: true }), [], 1000).status, "closed");
});
test("tableState freeUntil = next start", () => {
  const ts = tableState(table("t1"), [res()], 1000);
  assert.equal(ts.status, "free");
  assert.equal(ts.freeUntilMin, 1230);
  assert.equal(ts.next?.id, "r");
});
test("tableState seated with next → ending", () => {
  const cur = res({ id: "a", state: "seated", startMin: 1200, durationMin: 150 }); // до 1350
  const nxt = res({ id: "b", startMin: 1380 });
  const ts = tableState(table("t1"), [cur, nxt], 1345);
  assert.equal(ts.status, "ending");
  assert.equal(ts.current?.id, "a");
  assert.equal(ts.next?.id, "b");
});
test("statusLabel / tone", () => {
  assert.equal(statusLabel("late", 12), "Опаздывают 12 мин");
  assert.equal(statusLabel("noshow_prompt", 30), "Не пришли? · 30 мин");
  assert.equal(statusLabel("noshow_prompt", 312), "Не пришли? · 5 ч 12 мин");
  assert.equal(statusLabel("over", 45), "Время вышло");
  assert.equal(statusLabel("due", 0), "Ждём сейчас");
  assert.equal(statusLabel("soon", 20), "Скоро придут");
  assert.equal(statusLabel("seated", 0), "Сидят");
  assert.equal(statusLabel("ending", 5), "Заканчивают");
  assert.equal(statusLabel("free", 0), "Свободен");
  assert.equal(statusLabel("closed", 0), "Не используется");
  assert.equal(statusTone("free"), "success");
  assert.equal(statusTone("late_red"), "warning");
  assert.equal(statusTone("noshow_prompt"), "danger");
  // «Время вышло» — красным, только если до следующего резерва стола не больше 15 минут.
  assert.equal(statusTone("over"), "warning");
  assert.equal(statusTone("over", { nextStartMin: null, nowMin: 1300 }), "warning");
  assert.equal(statusTone("over", { nextStartMin: 1316, nowMin: 1300 }), "warning");
  assert.equal(statusTone("over", { nextStartMin: 1315, nowMin: 1300 }), "danger");
  assert.equal(statusTone("over", { nextStartMin: 1290, nowMin: 1300 }), "danger");
});
test("fitsTable small", () => {
  const r = fitsTable(table("t1"), [], { startMin: 1230, durationMin: 120, partySize: 6 });
  assert.deepEqual(r, { ok: false, reason: "small" });
});
test("fitsTable busy returns busyUntil", () => {
  const r = fitsTable(table("t1"), [res()], { startMin: 1300, durationMin: 60, partySize: 2 });
  assert.deepEqual(r, { ok: false, reason: "busy", busyUntil: 1350 });
});
test("fitsTable ok with next start", () => {
  const r = fitsTable(table("t1"), [res({ startMin: 1400 })], { startMin: 1230, durationMin: 120, partySize: 2 });
  assert.deepEqual(r, { ok: true, nextStartMin: 1400 });
});
test("fitsTable closed / console / vip", () => {
  const q = { startMin: 1230, durationMin: 60, partySize: 2 };
  assert.equal((fitsTable(table("t1", { closedToday: true }), [], q) as { reason: string }).reason, "closed");
  assert.equal((fitsTable(table("t1"), [], { ...q, console: true }) as { reason: string }).reason, "no_console");
  assert.equal((fitsTable(table("t1"), [], { ...q, vip: true }) as { reason: string }).reason, "not_vip");
});
test("reservation spans: every table the booking held this day, the old table marked not current", () => {
  const r = res({
    state: "seated", tableIds: ["t2"], startMin: 1200, arrivedMin: 1200, durationMin: 120,
    stints: [
      { tableId: "t1", fromMin: 1200, toMin: 1250, current: false },
      { tableId: "t2", fromMin: 1250, toMin: 1320, current: true },
    ],
  });
  assert.deepEqual(reservationTableIds(r), ["t1", "t2"]);
  assert.deepEqual(reservationDisplaySpans(r).map((b) => [b.tableId, b.from, b.to, b.current]), [["t1", 1200, 1250, false], ["t2", 1250, 1320, true]]);
  // Без строк базы — текущие столы брони.
  assert.deepEqual(reservationTableIds(res({ tableIds: ["t1", "t3"] })), ["t1", "t3"]);
});

test("fitsTable respects overstay", () => {
  const seated = res({ state: "seated", startMin: 1200, durationMin: 60 }); // до 1260
  const q = { startMin: 1290, durationMin: 60, partySize: 2 };
  assert.equal(fitsTable(table("t1"), [seated], q).ok, true); // без nowMin считаем по сроку
  assert.deepEqual(fitsTable(table("t1"), [seated], { ...q, nowMin: 1320 }), { ok: false, reason: "busy", busyUntil: 1320 });
});
test("fitsTable ignores excluded reservation", () => {
  const q = { startMin: 1230, durationMin: 120, partySize: 2 };
  assert.equal(fitsTable(table("t1"), [res()], q).ok, false);
  assert.equal(fitsTable(table("t1"), [res()], { ...q, excludeReservationId: "r" }).ok, true);
});
test("status boundaries", () => {
  const seated = res({ state: "seated", startMin: 1200, durationMin: 150 }); // конец 1350
  assert.equal(reservationStatus(seated, 1335, true).status, "ending"); // ровно 15
  assert.equal(reservationStatus(seated, 1334, true).status, "seated"); // 16
  assert.equal(reservationStatus(seated, 1350, true).status, "over"); // 0
  assert.equal(reservationStatus(seated, 1350, true).minutes, 0);
  assert.equal(reservationStatus(res(), 1234, false).status, "due"); // опоздание 4
  assert.equal(reservationStatus(res(), 1244, false).status, "late"); // опоздание 14
});

test("fitsTable refuses archived table", () => {
  const r = fitsTable(table("t1", { archived: true }), [], { startMin: 1230, durationMin: 60, partySize: 2 });
  assert.deepEqual(r, { ok: false, reason: "closed" });
});

// Те же примеры проверяет supabase/tests/hall-reservations.sql для private.crm_recorded_late.
type LateVector = { name: string; raw: number; confirmed: boolean | null; late: number };
const lateVectors = JSON.parse(readFileSync(new URL("./lateness.vectors.json", import.meta.url), "utf8")) as LateVector[];

test("recorded lateness: shared vectors with the database", () => {
  assert.equal(lateVectors.length, 8); // пустой или обрезанный файл не проходит молча (SQL ждёт столько же)
  for (const v of lateVectors) assert.equal(recordedLateness(v.raw, v.confirmed), v.late, v.name);
});

test("arrive asks only over the 15-minute hold; card statuses keep their thresholds", () => {
  assert.equal(LATE_GRACE_MIN, 15);
  assert.equal(lateNeedsChoice(15), false);
  assert.equal(lateNeedsChoice(16), true);
  // «Опаздывают» жёлтым с 5 минут и красным с 15 — как раньше.
  assert.equal(statusLabel(reservationStatus(res({ startMin: 1200 }), 1205, false).status, 5), "Опаздывают 5 мин");
  assert.equal(reservationStatus(res({ startMin: 1200 }), 1215, false).status, "late_red");
});

test("carryOver holds its table through busySpans: no free slot now, «Разместить» blocked, a later booking fits", () => {
  // Вчерашние гости по базе ещё сидят: отрезок с прихода вчера до «сейчас» (overstay).
  const carried = res({
    id: "c", state: "seated", startMin: -120, arrivedMin: -115, durationMin: 180, carriedFrom: "2026-11-28",
    stints: [{ tableId: "t1", fromMin: -115, toMin: 1215, current: true, overstay: true }],
  });
  const st = tableState(table("t1"), [carried], 1215);
  assert.equal(st.current?.id, "c"); // окно «Разместить» видит, что за столом сидят
  const now = fitsTable(table("t1"), [carried], { startMin: 1215, durationMin: 60, partySize: 2, nowMin: 1215 });
  assert.equal(now.ok, false);
  // Как в базе: бронь на вечер с занятым сейчас столом не пересекается (период её не держит).
  const later = fitsTable(table("t1"), [carried], { startMin: 1260, durationMin: 60, partySize: 2, nowMin: 1215 });
  assert.equal(later.ok, true);
});

test("table state lists every seated party by arrival", () => {
  const t = { id: "t1", hallId: "h", code: "1", name: "1", comfortGuests: 4, maxGuests: 4, seatingNote: null, description: null, console: null, isVip: false, vipHourPrice: null, sortOrder: 0, closedToday: false, archived: false };
  const seated = (id: string, arrivedMin: number) => ({ id, revision: 1, tableIds: ["t1"], guestId: null, startMin: 1100, durationMin: 200, partySize: 2, state: "seated" as const, confirmed: true, arrivedMin, finishedMin: null, channel: "walk_in" as const });
  const s = tableState(t, [seated("b", 1150), seated("a", 1120)], 1200);
  assert.deepEqual(s.seated.map((r) => r.id), ["a", "b"]);
  assert.equal(s.current?.id, "a");
  assert.deepEqual(tableState(t, [], 1200).seated, []);
});
