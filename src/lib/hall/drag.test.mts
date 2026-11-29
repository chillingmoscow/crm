import { test } from "node:test";
import assert from "node:assert/strict";
import { tableCard } from "./card.ts";
import { dragSource, dropTargets, refusalText, soonOnTable, withPending } from "./drag.ts";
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
  assert.deepEqual(v.get("t3"), { ok: false, reason: "busy", busy: { from: 21 * 60, to: 23 * 60, overstay: false } });
  assert.equal(refusalText(v.get("t3")!), "Занят 21:00–23:00");
  assert.equal(v.get("t4")?.ok, false);
  assert.equal(refusalText(v.get("t4")!), "Гости не поместятся");
  assert.equal(refusalText(v.get("t5")!), "Стол закрыт");
  assert.equal(refusalText(v.get("t6")!), "Стол закрыт");
  assert.equal(refusalText(v.get("t1")!), null);
});

test("drop targets: seated guests move now, so a table with overstaying guests is busy", () => {
  const tables = [table("1"), table("2")];
  const r = res("r", { state: "seated", startMin: 19 * 60, arrivedMin: 19 * 60 });
  // На столе 2 засиделись: резерв кончился в 20:00, а гости ещё сидят.
  const over = res("o", { tableIds: ["t2"], state: "seated", startMin: 18 * 60, arrivedMin: 18 * 60, durationMin: 120 });
  const v = dropTargets(tables, [r, over], r, NOW);
  assert.equal(v.get("t2")?.ok, false);
  assert.match(refusalText(v.get("t2")!) ?? "", /время вышло/);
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

test("drop targets: a soon booking that overlaps the moved one stays a refusal", () => {
  const tables = [table("1"), table("2")];
  const r = res("r", { state: "seated", startMin: 19 * 60, arrivedMin: 19 * 60, durationMin: 180 });
  const soon = res("s", { tableIds: ["t2"], startMin: 20 * 60 + 50, durationMin: 120 });
  const v = dropTargets(tables, [r, soon], r, NOW);
  assert.equal(v.get("t2")?.ok, false);
  assert.equal(refusalText(v.get("t2")!), "Занят 20:50–22:50");
});

test("pending move: shown on the new table until the server sends another revision", () => {
  const a = res("a", { revision: 3, tableIds: ["t1"] });
  const b = res("b", { tableIds: ["t2"] });
  const rs = [a, b];
  assert.equal(withPending(rs, new Map()), rs);
  const moved = withPending(rs, new Map([["a", { revision: 3, tableIds: ["t5"] }]]));
  assert.deepEqual(moved[0].tableIds, ["t5"]);
  assert.equal(moved[1], b);
  assert.deepEqual(a.tableIds, ["t1"]);
  // Сервер прислал новую ревизию — перенос больше не накладывается.
  const fresh = [{ ...a, revision: 4, tableIds: ["t5"] }, b];
  assert.equal(withPending(fresh, new Map([["a", { revision: 3, tableIds: ["t9"] }]])), fresh);
});
