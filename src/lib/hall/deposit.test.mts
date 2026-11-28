import { test } from "node:test";
import assert from "node:assert/strict";
import { depositFor, depositForStints } from "./deposit.ts";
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

test("deposit by stints: VIP time before a move is kept, VIP after a move counts from the move", () => {
  const vip = t("v", true, 3000);
  const reg = t("r", false, null);
  // VIP 3 ч, пересадили на обычный через 1 ч 10 мин: 2 начатых часа за VIP.
  assert.equal(depositForStints([{ table: vip, fromMin: 0, toMin: 70 }, { table: reg, fromMin: 70, toMin: 180 }]), 6000);
  // VIP 2 ч, пересадили через 1 ч 10 мин: всё равно 2 начатых часа.
  assert.equal(depositForStints([{ table: vip, fromMin: 0, toMin: 70 }, { table: reg, fromMin: 70, toMin: 120 }]), 6000);
  // Обычный 3 ч, на VIP через 1 ч: 2 часа с момента пересадки.
  assert.equal(depositForStints([{ table: reg, fromMin: 0, toMin: 60 }, { table: vip, fromMin: 60, toMin: 180 }]), 6000);
  // Пустой отрезок — ноль.
  assert.equal(depositForStints([{ table: vip, fromMin: 90, toMin: 90 }]), 0);
});
