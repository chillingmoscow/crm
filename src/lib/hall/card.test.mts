import { test } from "node:test";
import assert from "node:assert/strict";
import { formatTimer, seatedTimer, tableCard, walkInMinutes } from "./card.ts";
import type { HallOpenOrder } from "./open-orders.ts";
import type { HallReservation, HallTable } from "./types.ts";

const table = (id = "t1", extra: Partial<HallTable> = {}): HallTable => ({
  id, hallId: "h", code: id, name: id, comfortGuests: 4, maxGuests: 4, seatingNote: null, description: null, console: null,
  isVip: false, vipHourPrice: null, sortOrder: 0, closedToday: false, archived: false, ...extra,
});
const res = (extra: Partial<HallReservation> = {}): HallReservation => ({
  id: "r", revision: 1, tableIds: ["t1"], guestId: null, startMin: 1230, durationMin: 120,
  partySize: 2, state: "booked", confirmed: true, arrivedMin: null, finishedMin: null,
  channel: "call", ...extra,
});

test("formatTimer", () => {
  assert.equal(formatTimer(105), "1:45");
  assert.equal(formatTimer(5), "0:05");
  assert.equal(formatTimer(-3), "0:00");
});

test("seated timer: elapsed from arrival, rest to booking end", () => {
  const r = res({ state: "seated", startMin: 1170, arrivedMin: 1174, durationMin: 150 }); // конец 1320
  const t = seatedTimer(r, 1215);
  assert.equal(t.elapsed, "0:41");
  assert.equal(t.rest, "ещё 1:45");
  assert.equal(t.over, false);
  assert.equal(t.ending, false);
  assert.ok(Math.abs(t.progress - 0.3) < 1e-9);
});

test("seated timer: last 15 min is ending, after end is over", () => {
  const r = res({ state: "seated", arrivedMin: 1230 }); // конец 1350
  assert.equal(seatedTimer(r, 1336).ending, true);
  const over = seatedTimer(r, 1395);
  assert.equal(over.over, true);
  assert.equal(over.rest, "+0:45 сверх резерва");
  assert.equal(over.progress, 1);
});

test("seated card shows next booking in footer and alerts when over", () => {
  const seated = res({ id: "a", state: "seated", arrivedMin: 1230 });
  const next = res({ id: "b", startMin: 1380 });
  const c = tableCard(table(), [next, seated], 1400 - 5, true); // 1395: время вышло
  assert.equal(c.kind, "seated");
  assert.equal(c.status, "over");
  assert.equal(c.label, "Время вышло");
  assert.equal(c.alert, "danger"); // следующих ждут уже 15 минут — стол нужен сейчас
  assert.equal(tableCard(table(), [seated], 1395, true).alert, "warning"); // дальше никого
  assert.equal(c.main?.id, "a");
  assert.equal(c.following?.id, "b");
});

test("waiting card: late guest, footer = booking after", () => {
  const late = res({ id: "a", startMin: 1205 });
  const later = res({ id: "b", startMin: 1400 });
  const c = tableCard(table(), [later, late], 1217, true);
  assert.equal(c.kind, "waiting");
  assert.equal(c.label, "Опаздывают 12 мин");
  assert.equal(c.alert, "warning");
  assert.equal(c.waitText, "резерв на 20:05");
  assert.equal(c.following?.id, "b");
});

test("soon card says in how many minutes", () => {
  const c = tableCard(table(), [res({ startMin: 1230 })], 1218, true);
  assert.equal(c.kind, "soon");
  assert.equal(c.label, "Скоро придут");
  assert.equal(c.waitText, "через 12 мин");
  assert.equal(c.alert, null);
});

test("free card: until next booking, or the whole evening", () => {
  const c = tableCard(table(), [res({ startMin: 1290 })], 1215, true);
  assert.equal(c.kind, "free");
  assert.deepEqual(c.free, { title: "До 21:30", sub: "свободен 1 ч 15 мин", dayCount: 1 });
  assert.equal(c.gapMin, 75);
  assert.equal(c.following?.startMin, 1290);
  const empty = tableCard(table(), [], 1215, true);
  assert.deepEqual(empty.free, { title: "Весь вечер", sub: "резервов больше нет", dayCount: 0 });
  assert.equal(empty.gapMin, null);
});

test("other day shows the plan without «now»", () => {
  // Завтра: «сейчас» в минутах того дня отрицательное.
  const c = tableCard(table(), [res({ startMin: 1290 }), res({ id: "x", startMin: 1500 })], -200, false);
  assert.equal(c.kind, "free");
  assert.deepEqual(c.free, { title: "До 21:30", sub: null, dayCount: 2 });
  assert.equal(c.gapMin, null);
  // Вчера: несостоявшаяся бронь не превращается в «опаздывают 1000 мин».
  const past = tableCard(table(), [res({ startMin: 1230 })], 2900, false);
  assert.equal(past.kind, "free");
  assert.equal(past.label, "Свободен");
});

test("past day: a booking left waiting or a table left seated is unclosed, not history", () => {
  // Вчера (isPast): бронь осталась «ждём» — статус, а не «Свободен».
  const waiting = tableCard(table(), [res({ startMin: 1230 }), res({ id: "x", startMin: 1500 })], 2900, false, true);
  assert.equal(waiting.kind, "unclosed");
  assert.equal(waiting.label, "Ждём — не закрыто");
  assert.equal(waiting.tone, "warning");
  assert.equal(waiting.main?.id, "r");
  assert.equal(waiting.following?.id, "x");
  assert.equal(waiting.waitText, "резерв на 20:30");
  // Стол остался «сидят»: без таймера (сутки «сверх брони» ничего не говорят), с приходом и концом брони.
  const seated = tableCard(table(), [res({ id: "s", state: "seated", startMin: 1200, arrivedMin: 1210, durationMin: 120 })], 2900, false, true);
  assert.equal(seated.kind, "unclosed");
  assert.equal(seated.label, "Сидят — стол не закрыт");
  assert.equal(seated.timer, null);
  assert.equal(seated.waitText, "с 20:10, резерв до 22:00");
  // Закрытое в прошлом дне — как раньше.
  const done = tableCard(table(), [res({ state: "finished", arrivedMin: 1230, finishedMin: 1300 })], 2900, false, true);
  assert.equal(done.kind, "free");
});

test("cancelled bookings do not count", () => {
  const c = tableCard(table(), [res({ state: "cancelled", startMin: 1240 })], 1215, true);
  assert.equal(c.kind, "free");
  assert.equal(c.free?.dayCount, 0);
});

test("closed table", () => {
  const c = tableCard(table("t1", { closedToday: true }), [], 1215, true);
  assert.equal(c.kind, "closed");
  assert.equal(c.label, "Не используется");
});

test("walk-in length mirrors the database", () => {
  assert.equal(walkInMinutes(null), 180);
  assert.equal(walkInMinutes(74), 74);
  assert.equal(walkInMinutes(300), 180);
  assert.equal(walkInMinutes(10), 30);
});

test("today: a table still held by yesterday's open seating reads «Сидят — стол не закрыт» with that day", () => {
  const carried = res({
    id: "c", state: "seated", startMin: -120, arrivedMin: -115, durationMin: 180, carriedFrom: "2026-11-28",
    stints: [{ tableId: "t1", fromMin: -115, toMin: 1215, current: true, overstay: true }],
  });
  const next = res({ id: "n", startMin: 1290 });
  const c = tableCard(table(), [next, carried], 1215, true);
  assert.equal(c.kind, "unclosed");
  assert.equal(c.label, "Сидят — стол не закрыт");
  assert.equal(c.waitText, "с 28\u00a0ноя, 22:05");
  assert.equal(c.main?.id, "c");
  assert.equal(c.following?.id, "n");
  assert.equal(c.timer, null);
});

test("several parties: the table frees when the last of them leaves", async () => {
  const { soonFree } = await import("./card.ts");
  const seated = (id: string, startMin: number, durationMin: number) => res({ id, state: "seated", startMin, arrivedMin: startMin, durationMin });
  const a = seated("a", 1080, 120); // до 20:00
  const long = tableCard(table(), [a, seated("b", 1140, 180)], 1180, true); // до 22:00
  assert.equal(long.timer?.until, "20:00");
  assert.equal(long.freesAt?.until, "22:00");
  assert.equal(soonFree(long), false);
  const short = tableCard(table(), [a, seated("c", 1140, 75)], 1180, true); // до 20:15
  assert.equal(short.freesAt?.until, "20:15");
  // Кто-то уже сидит сверх резерва — когда освободится, неизвестно.
  const over = tableCard(table(), [seated("o", 960, 120), seated("c", 1140, 75)], 1180, true);
  assert.equal(over.freesAt, null);
  assert.equal(soonFree(over), false);
});

test("soon free: seated with 30 minutes or less left, not over", async () => {
  const { soonFree } = await import("./card.ts");
  const timer = (remainingMin: number) => ({ elapsed: "", rest: "", until: "", overBy: null, over: remainingMin <= 0, ending: false, progress: 0, remainingMin });
  assert.equal(soonFree({ kind: "seated", freesAt: timer(20) }), true);
  assert.equal(soonFree({ kind: "seated", freesAt: timer(30) }), true);
  assert.equal(soonFree({ kind: "seated", freesAt: timer(31) }), false);
  assert.equal(soonFree({ kind: "seated", freesAt: timer(-5) }), false);
  assert.equal(soonFree({ kind: "free", freesAt: null }), false);
});

const order = (extra: Partial<HallOpenOrder> = {}): HallOpenOrder => ({
  tableId: "t1", orderId: 7, openedAt: "2026-12-01T14:42:00Z", openedMin: 1062, total: 3690, guests: 1, waiter: "Лена", ...extra,
});

test("free table with an open cashier order — «Занят по кассе», still seatable", () => {
  const c = tableCard(table(), [], 1215, true, false, order());
  assert.equal(c.kind, "cashier");
  assert.equal(c.label, "Занят по кассе");
  assert.equal(c.tone, "neutral");
  assert.equal(c.cashier?.orderId, 7);
  assert.equal(c.gapMin, null);
});

test("free table with a booking in an hour and an open order — cashier, booking in the footer", () => {
  const later = res({ id: "b", startMin: 1275 });
  const c = tableCard(table(), [later], 1215, true, false, order());
  assert.equal(c.kind, "cashier");
  assert.equal(c.following?.id, "b");
  assert.equal(c.gapMin, 60);
});

test("seated guests and an open order — seated, the order is only a caption", () => {
  const seated = res({ id: "a", state: "seated", arrivedMin: 1200 });
  const c = tableCard(table(), [seated], 1215, true, false, order());
  assert.equal(c.kind, "seated");
  assert.equal(c.cashier?.orderId, 7);
});

test("no order, or another day — no cashier", () => {
  assert.equal(tableCard(table(), [], 1215, true).cashier, null);
  assert.equal(tableCard(table(), [], 1215, true).kind, "free");
  const c = tableCard(table(), [], 1215, false, false, order());
  assert.equal(c.kind, "free");
  assert.equal(c.cashier, null);
});

test("closed table ignores an order", () => {
  const c = tableCard(table("t1", { closedToday: true }), [], 1215, true, false, order());
  assert.equal(c.kind, "closed");
});

test("several parties at one table: the first in the body, the rest listed", () => {
  const a = res({ id: "a", state: "seated", startMin: 1200, arrivedMin: 1200 });
  const b = res({ id: "b", state: "seated", startMin: 1190, arrivedMin: 1215 });
  const c = res({ id: "c", state: "seated", startMin: 1220, arrivedMin: 1220 });
  const card = tableCard(table(), [c, b, a], 1230, true);
  assert.equal(card.kind, "seated");
  assert.equal(card.main?.id, "a");
  assert.deepEqual(card.others.map((r) => r.id), ["b", "c"]);
  assert.deepEqual(tableCard(table(), [a], 1230, true).others, []);
  assert.deepEqual(tableCard(table(), [res({ startMin: 1240 })], 1230, true).others, []);
});

test("left open from yesterday plus today's party: both are on the card", () => {
  const old = res({ id: "old", state: "seated", startMin: -200, arrivedMin: -200, carriedFrom: "2026-11-28" });
  const today = res({ id: "new", state: "seated", startMin: 1200, arrivedMin: 1200 });
  const card = tableCard(table(), [today, old], 1230, true);
  assert.equal(card.main?.id, "old");
  assert.deepEqual(card.others.map((r) => r.id), ["new"]);
});

test("several parties: the frame follows the most urgent one, not only the first", () => {
  // Первая сидит до 23:00, вторая засиделась с 21:10, а в 21:40 стол нужен следующим.
  const a = res({ id: "a", state: "seated", startMin: 1200, arrivedMin: 1200, durationMin: 180 });
  const b = res({ id: "b", state: "seated", startMin: 1210, arrivedMin: 1210, durationMin: 60 });
  const next = res({ id: "c", startMin: 1300 });
  const card = tableCard(table(), [a, b, next], 1290, true);
  assert.equal(card.main?.id, "a");
  assert.equal(card.alert, "danger");
  // Следующих гостей нет — засидевшаяся компания просто жёлтая у себя в строке.
  assert.equal(tableCard(table(), [a, b], 1290, true).alert, null);
});
