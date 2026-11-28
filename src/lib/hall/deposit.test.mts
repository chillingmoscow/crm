import { test } from "node:test";
import assert from "node:assert/strict";
import { depositFor } from "./deposit.ts";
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
