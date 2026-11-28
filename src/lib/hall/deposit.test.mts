import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { depositFor, depositForTables, depositStintHours } from "./deposit.ts";
import type { HallTable } from "./types.ts";

const t = (id: string, vip: boolean, price: number | null): HallTable => ({
  id, hallId: "h", code: id, name: id, minGuests: 1, maxGuests: 6, console: null,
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

test("deposit by tables: booked time on VIP before a move is kept, VIP after a move counts from the move", () => {
  const vip = t("v", true, 3000);
  const reg = t("r", false, null);
  // VIP 3 ч, пересадили на обычный через 1 ч 10 мин: 2 начатых часа за VIP.
  assert.equal(depositForTables({ startMin: 0, durationMin: 180 }, [
    { table: vip, sinceMin: null, releasedMin: 70 }, { table: reg, sinceMin: 70, releasedMin: null }]), 6000);
  // VIP 2 ч, пересадили через 1 ч 10 мин: всё равно 2 начатых часа.
  assert.equal(depositForTables({ startMin: 0, durationMin: 120 }, [
    { table: vip, sinceMin: null, releasedMin: 70 }, { table: reg, sinceMin: 70, releasedMin: null }]), 6000);
  // Обычный 3 ч, на VIP через 1 ч: 2 часа с момента пересадки.
  assert.equal(depositForTables({ startMin: 0, durationMin: 180 }, [
    { table: reg, sinceMin: null, releasedMin: 60 }, { table: vip, sinceMin: 60, releasedMin: null }]), 6000);
});

test("deposit after a move off VIP does not depend on arrival", () => {
  const vip = t("v", true, 3000);
  const reg = t("r", false, null);
  // VIP 18:00–21:00, пришли в 18:40, пересадили в 19:10: за VIP — 18:00–19:10, 2 часа.
  assert.equal(depositForTables({ startMin: 18 * 60, durationMin: 180 }, [
    { table: vip, sinceMin: null, releasedMin: 19 * 60 + 10 }, { table: reg, sinceMin: 19 * 60 + 10, releasedMin: null }]), 6000);
  // VIP 18:00–20:00, пришли в 17:00, пересадили в 19:30: за VIP — 18:00–19:30, 2 часа (не 3).
  assert.equal(depositForTables({ startMin: 18 * 60, durationMin: 120 }, [
    { table: vip, sinceMin: null, releasedMin: 19 * 60 + 30 }, { table: reg, sinceMin: 19 * 60 + 30, releasedMin: null }]), 6000);
  // Без пересадки — часы брони, как бы ни пришли.
  assert.equal(depositForTables({ startMin: 18 * 60, durationMin: 120 }, [{ table: vip, sinceMin: null, releasedMin: null }]), 6000);
});
