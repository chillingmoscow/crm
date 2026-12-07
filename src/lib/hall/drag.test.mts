import { test } from "node:test";
import assert from "node:assert/strict";
import { tableCard } from "./card.ts";
import { dragSource, dropTargets, pendingMoves, refusalText, soonOnTable, withPending, type PendingMoves } from "./drag.ts";
import type { HallReservation, HallTable } from "./types.ts";

const table = (code: string, over: Partial<HallTable> = {}): HallTable => ({
  id: `t${code}`, hallId: "h1", code, name: `Стол ${code}`, comfortGuests: 4, maxGuests: 4, seatingNote: null, description: null, console: null,
  isVip: false, vipHourPrice: null, sortOrder: Number(code) || 0, closedToday: false, archived: false, ...over,
});
const res = (id: string, over: Partial<HallReservation> = {}): HallReservation => ({
  id, revision: 1, tableIds: ["t1"], guestId: "g", startMin: 20 * 60, durationMin: 150, partySize: 2,
  state: "booked", confirmed: true, arrivedMin: null, finishedMin: null, channel: "call", ...over,
});

const NOW = 20 * 60 + 30;

test("drag source: seated guests and the nearest booking on a single table", () => {
  const t1 = table("1");
  const seated = res("s", { state: "seated", startMin: 19 * 60, arrivedMin: 19 * 60 });
  assert.equal(dragSource(tableCard(t1, [seated], NOW, true, false))?.id, "s");
  // Ждём гостей (время наступило) и «скоро придут».
  const due = res("d", { startMin: 20 * 60 + 15 });
  assert.equal(dragSource(tableCard(t1, [due], NOW, true, false))?.id, "d");
  const soon = res("n", { startMin: 20 * 60 + 50 });
  assert.equal(dragSource(tableCard(t1, [soon], NOW, true, false))?.id, "n");
});

test("drag source: nothing on free and closed tables, multi-table and carried-over bookings", () => {
  const t1 = table("1");
  assert.equal(dragSource(tableCard(t1, [], NOW, true, false)), null);
  assert.equal(dragSource(tableCard(table("1", { closedToday: true }), [], NOW, true, false)), null);
  // Резерв далеко вечером: карточка свободна, резерв лишь тихой строкой — не тащится.
  const later = res("l", { startMin: 23 * 60 });
  assert.equal(dragSource(tableCard(t1, [later], NOW, true, false)), null);
  const pair = res("p", { state: "seated", tableIds: ["t1", "t2"], startMin: 19 * 60, arrivedMin: 19 * 60 });
  assert.equal(dragSource(tableCard(t1, [pair], NOW, true, false)), null);
  const carried = res("c", { state: "seated", startMin: 19 * 60, arrivedMin: 19 * 60, carriedFrom: "2026-11-28" });
  assert.equal(dragSource(tableCard(t1, [carried], NOW, true, false)), null);
});

test("drop targets: free tables open, own table neutral, busy / small / closed refused with a reason", () => {
  const tables = [
    table("1"), table("2"), table("3"), table("4", { maxGuests: 2, comfortGuests: 2 }),
    table("5", { closedToday: true }), table("6", { archived: true }),
  ];
  const r = res("r", { state: "seated", startMin: 19 * 60, arrivedMin: 19 * 60, partySize: 3 });
  const other = res("o", { tableIds: ["t3"], startMin: 21 * 60, durationMin: 120 });
  const v = dropTargets(tables, [r, other], r, NOW);
  assert.deepEqual(v.get("t1"), { ok: false, reason: "same" });
  assert.deepEqual(v.get("t2"), { ok: true });
  // Стол с резервом сидящим не отказывает (499): бросить можно после вопроса.
  assert.deepEqual(v.get("t3"), { ok: true, soon: other, shared: true });
  // Резерв на занятое время по-прежнему не переносят.
  const wait = res("w", { startMin: 21 * 60, partySize: 3 });
  assert.deepEqual(dropTargets(tables, [wait, other], wait, NOW).get("t3"), { ok: false, reason: "busy", busy: { from: 21 * 60, to: 23 * 60, overstay: false } });
  assert.equal(v.get("t4")?.ok, false);
  assert.equal(refusalText(v.get("t4")!), "Гости не поместятся");
  assert.equal(refusalText(v.get("t5")!), "Стол закрыт");
  assert.equal(refusalText(v.get("t6")!), "Стол закрыт");
  assert.equal(refusalText(v.get("t1")!), null);
});

test("drop targets: a table with overstaying guests takes seated ones as a shared seat, refuses a booking", () => {
  const tables = [table("1"), table("2")];
  const r = res("r", { state: "seated", startMin: 19 * 60, arrivedMin: 19 * 60 });
  // На столе 2 засиделись: резерв кончился в 20:00, а гости ещё сидят.
  const over = res("o", { tableIds: ["t2"], state: "seated", startMin: 18 * 60, arrivedMin: 18 * 60, durationMin: 120 });
  assert.deepEqual(dropTargets(tables, [r, over], r, NOW).get("t2"), { ok: true, shared: true });
  const wait = res("w", { startMin: 20 * 60 });
  const v = dropTargets(tables, [wait, over], wait, NOW).get("t2")!;
  assert.equal(v.ok, false);
  assert.match(refusalText(v) ?? "", /время вышло/);
});

test("drop targets: a booking needs the new table for its own time, not from now", () => {
  const tables = [table("1"), table("2"), table("3")];
  const r = res("r", { startMin: 22 * 60, durationMin: 120 });
  // Стол 2 занят днём и освобождается к 22:00 — для резерва на 22:00 подходит.
  const day = res("a", { tableIds: ["t2"], startMin: 19 * 60, durationMin: 180 });
  // Стол 3 занят с 23:00 — пересекается с резервом 22:00–00:00.
  const late = res("b", { tableIds: ["t3"], startMin: 23 * 60, durationMin: 120 });
  const v = dropTargets(tables, [r, day, late], r, NOW);
  assert.deepEqual(v.get("t2"), { ok: true });
  assert.equal(v.get("t3")?.ok, false);
});

test("drop targets: a table where guests are coming soon is allowed but flagged", () => {
  const tables = [table("1"), table("2"), table("3")];
  // Засиделись: резерв кончился в 20:00, сейчас 20:30 — новому столу они нужны лишь «сейчас».
  const r = res("r", { state: "seated", startMin: 18 * 60, arrivedMin: 18 * 60, durationMin: 120 });
  // К столу 2 придут в 20:50 (через 20 минут) — «Скоро придут».
  const soon = res("s", { tableIds: ["t2"], startMin: 20 * 60 + 50, durationMin: 120 });
  // К столу 3 — в 21:30, это ещё не «скоро».
  const later = res("l", { tableIds: ["t3"], startMin: 21 * 60 + 30, durationMin: 120 });
  const v = dropTargets(tables, [r, soon, later], r, NOW);
  const t2 = v.get("t2");
  assert.ok(t2?.ok);
  assert.equal(t2.ok && t2.soon?.id, "s");
  assert.deepEqual(v.get("t3"), { ok: true });
  assert.equal(soonOnTable(tables[1], [soon], NOW)?.id, "s");
  assert.equal(soonOnTable(tables[2], [later], NOW), null);
});

test("drop targets: a soon booking that overlaps seated guests is allowed, flagged twice", () => {
  const tables = [table("1"), table("2")];
  const r = res("r", { state: "seated", startMin: 19 * 60, arrivedMin: 19 * 60, durationMin: 180 });
  const soon = res("s", { tableIds: ["t2"], startMin: 20 * 60 + 50, durationMin: 120 });
  const v = dropTargets(tables, [r, soon], r, NOW);
  assert.deepEqual(v.get("t2"), { ok: true, soon, shared: true });
});

test("drag source: a late booking is dragged; past and future days are view-only", () => {
  const t1 = table("1");
  // Опаздывают: резерв на 20:00, сейчас 20:30.
  const late = res("late", { startMin: 20 * 60 });
  const model = tableCard(t1, [late], NOW, true, false);
  assert.equal(model.kind, "waiting");
  assert.equal(dragSource(model)?.id, "late");
  // Прошедший день: незакрытые гости — «Не закрыт», не тащатся.
  const seated = res("s", { state: "seated", startMin: 19 * 60, arrivedMin: 19 * 60 });
  assert.equal(dragSource(tableCard(t1, [seated], NOW, false, true)), null);
  // Будущий день: «сейчас» нет, карточка свободна с резервом тихой строкой — не тащится.
  const future = res("f", { startMin: 20 * 60 + 15 });
  assert.equal(dragSource(tableCard(t1, [future], NOW, false, false)), null);
});

test("drop targets: a table held by a multi-table booking is busy", () => {
  const tables = [table("1"), table("2"), table("3"), table("4")];
  const r = res("r", { startMin: 20 * 60, durationMin: 120 });
  const pair = res("p", { tableIds: ["t2", "t3"], startMin: 21 * 60, durationMin: 120 });
  const v = dropTargets(tables, [r, pair], r, NOW);
  assert.equal(refusalText(v.get("t2")!), "Занят 21:00–23:00");
  assert.equal(refusalText(v.get("t3")!), "Занят 21:00–23:00");
  assert.deepEqual(v.get("t4"), { ok: true });
});

test("drop targets: a booking keeps its PlayStation / VIP wishes, seated guests do not", () => {
  const tables = [table("1"), table("2", { console: "ps5" }), table("3"), table("4", { isVip: true, maxGuests: 6 })];
  const ps = { console: true, vip: false };
  const booking = res("b", { startMin: 21 * 60 });
  const v = dropTargets(tables, [booking], booking, NOW, ps);
  assert.equal(v.get("t2")?.ok, true);
  assert.equal(refusalText(v.get("t3")!), "Нет PlayStation");
  const vip = dropTargets(tables, [booking], booking, NOW, { console: false, vip: true });
  assert.equal(refusalText(vip.get("t3")!), "Не VIP");
  assert.equal(vip.get("t4")?.ok, true);
  // Сидящих пересаживают, как «Пересадить»: пожелания не проверяются.
  const seated = res("s", { state: "seated", startMin: 19 * 60, arrivedMin: 19 * 60 });
  assert.equal(dropTargets(tables, [seated], seated, NOW, ps).get("t3")?.ok, true);
});

test("drop targets: moving to or from a VIP table recalculates the deposit", () => {
  const tables = [table("1"), table("2"), table("4", { isVip: true }), table("5", { isVip: true })];
  const r = res("r", { startMin: 21 * 60 });
  const v = dropTargets(tables, [r], r, NOW);
  assert.deepEqual(v.get("t2"), { ok: true });
  assert.deepEqual(v.get("t4"), { ok: true, deposit: true });
  // С VIP на VIP депозит по-прежнему за VIP-стол; с VIP на обычный — пересчитается.
  const fromVip = res("v", { tableIds: ["t4"], startMin: 21 * 60 });
  const w = dropTargets(tables, [fromVip], fromVip, NOW);
  assert.deepEqual(w.get("t5"), { ok: true });
  assert.deepEqual(w.get("t1"), { ok: true, deposit: true });
});

test("pending moves: shown at once, rolled back on refusal", () => {
  const a = res("a", { revision: 3, tableIds: ["t1"] });
  const b = res("b", { tableIds: ["t2"] });
  const rs = [a, b];
  const none: PendingMoves = new Map();
  assert.equal(withPending(rs, none), rs);
  const started = pendingMoves(none, { type: "start", id: "a", base: 3, tableIds: ["t5"] });
  const shown = withPending(rs, started);
  assert.deepEqual(shown[0].tableIds, ["t5"]);
  assert.equal(shown[0].revision, 3);
  assert.equal(shown[1], b);
  assert.deepEqual(a.tableIds, ["t1"]);
  // Отказ базы — бронь там, где она по данным сервера.
  const failed = pendingMoves(started, { type: "fail", id: "a" });
  assert.equal(withPending(rs, failed), rs);
  assert.equal(pendingMoves(failed, { type: "fail", id: "a" }), failed);
});

test("pending moves: a confirmed move keeps the server revision while the day is not re-read", () => {
  const a = res("a", { revision: 3, tableIds: ["t1"] });
  let m = pendingMoves(new Map(), { type: "start", id: "a", base: 3, tableIds: ["t5"] });
  m = pendingMoves(m, { type: "confirm", id: "a", revision: 4 });
  // Перечитать день не удалось: на экране бронь ревизии 3 — карточка остаётся на новом столе,
  // а следующая команда уйдёт с ревизией 4.
  m = pendingMoves(m, { type: "sync", rs: [a] });
  const shown = withPending([a], m)[0];
  assert.deepEqual(shown.tableIds, ["t5"]);
  assert.equal(shown.revision, 4);
  // «Отменить»: обратный перенос поверх подтверждённого — с той же базой 3, ревизией с сервера.
  m = pendingMoves(m, { type: "start", id: "a", base: 3, tableIds: ["t1"] });
  assert.deepEqual(withPending([a], m)[0].tableIds, ["t1"]);
  m = pendingMoves(m, { type: "confirm", id: "a", revision: 5 });
  assert.equal(withPending([a], m)[0].revision, 5);
  // День перечитали — сервер прислал свою ревизию, показанный перенос больше не нужен.
  const fresh = [{ ...a, revision: 5 }];
  const synced = pendingMoves(m, { type: "sync", rs: fresh });
  assert.equal(synced.size, 0);
  assert.equal(withPending(fresh, synced), fresh);
  // Бронь пропала (отменили на другом устройстве) — тоже убрать; ничего не изменилось — тот же объект.
  const other = pendingMoves(new Map(), { type: "start", id: "x", base: 1, tableIds: ["t2"] });
  assert.equal(pendingMoves(other, { type: "sync", rs: [a] }).size, 0);
  assert.equal(pendingMoves(synced, { type: "sync", rs: fresh }), synced);
  assert.equal(pendingMoves(synced, { type: "confirm", id: "a", revision: 9 }), synced);
});

test("seated guests may be dropped on an occupied table — as a shared seat; bookings may not", () => {
  const tables = [table("1"), table("2")];
  const r = res("r", { state: "seated", startMin: 19 * 60, arrivedMin: 19 * 60 });
  const there = res("o", { tableIds: ["t2"], state: "seated", startMin: 19 * 60, arrivedMin: 19 * 60 });
  assert.deepEqual(dropTargets(tables, [r, there], r, NOW).get("t2"), { ok: true, shared: true });
  const booked = res("b", { startMin: 20 * 60 + 45 });
  const v = dropTargets(tables, [booked, there], booked, NOW).get("t2");
  assert.equal(v?.ok, false);
});

test("a card with two parties is not dragged: it is not clear whom to move", () => {
  const a = res("a", { state: "seated", startMin: 19 * 60, arrivedMin: 19 * 60 });
  const b = res("b", { state: "seated", startMin: 20 * 60, arrivedMin: 20 * 60 });
  assert.equal(dragSource(tableCard(table("1"), [a, b], NOW, true, false)), null);
});
