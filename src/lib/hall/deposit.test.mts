import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { depositFor, depositStintHours } from "./deposit.ts";
import type { HallTable } from "./types.ts";

const t = (id: string, vip: boolean, price: number | null): HallTable => ({
  id, hallId: "h", code: id, name: id, comfortGuests: 6, maxGuests: 6, seatingNote: null, description: null, console: null,
  isVip: vip, vipHourPrice: price, sortOrder: 0, closedToday: false, archived: false,
});

test("deposit per started hour", () => {
  assert.equal(depositFor([t("a", true, 3000)], 150), 9000);
});
test("two vip tables summed", () => {
  assert.equal(depositFor([t("a", true, 3000), t("b", true, 2000)], 120), 10000);
});
test("non-vip table adds 0", () => {
  assert.equal(depositFor([t("a", false, null), t("b", true, 3000)], 60), 3000);
  assert.equal(depositFor([t("a", false, 500)], 60), 0);
});

type Vector = { name: string; start: number; dur: number; since: number | null; released: number | null; hours: number };
// Те же примеры проверяет supabase/tests/hall-reservations.sql для crm_deposit_stint_hours.
const vectors = JSON.parse(readFileSync(new URL("./deposit.vectors.json", import.meta.url), "utf8")) as Vector[];

test("deposit stint hours: shared vectors (same as the SQL test)", () => {
  assert.equal(vectors.length, 10);
  for (const v of vectors) assert.equal(depositStintHours(v.start, v.dur, v.since, v.released), v.hours, v.name);
});

test("deposit stint hours: booked time on VIP before a move is kept, VIP after a move counts from the move", () => {
  // VIP 3 ч, пересадили на обычный через 1 ч 10 мин: 2 начатых часа за VIP.
  assert.equal(depositStintHours(0, 180, null, 70), 2);
  // VIP 2 ч, пересадили через 1 ч 10 мин: всё равно 2 начатых часа.
  assert.equal(depositStintHours(0, 120, null, 70), 2);
  // Обычный 3 ч, на VIP через 1 ч: 2 часа с момента пересадки.
  assert.equal(depositStintHours(0, 180, 60, null), 2);
  // VIP 18:00–20:00, пересадили в 19:30: за VIP — 18:00–19:30, 2 часа, как бы ни пришли.
  assert.equal(depositStintHours(18 * 60, 120, null, 19 * 60 + 30), 2);
});
