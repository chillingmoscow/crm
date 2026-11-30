import { test } from "node:test";
import assert from "node:assert/strict";
import { homeGridSpans } from "./home-layout.ts";

test("порядок по умолчанию — как в макете: 7+5, 7+5, выплаты на всю ширину", () => {
  assert.deepEqual(homeGridSpans(["metrics", "shift", "reservations", "tasks", "payouts"]), [7, 5, 7, 5, 12]);
});

test("широкий за узким — 5+7; два одинаковых — пополам", () => {
  assert.deepEqual(homeGridSpans(["tasks", "reservations"]), [5, 7]);
  assert.deepEqual(homeGridSpans(["metrics", "reservations"]), [6, 6]);
  assert.deepEqual(homeGridSpans(["shift", "tasks"]), [6, 6]);
});

test("одиночный блок и блок перед выплатами — на всю ширину", () => {
  assert.deepEqual(homeGridSpans(["reservations"]), [12]);
  assert.deepEqual(homeGridSpans(["reservations", "payouts", "tasks"]), [12, 12, 12]);
  assert.deepEqual(homeGridSpans(["metrics", "shift", "reservations"]), [7, 5, 12]);
  assert.deepEqual(homeGridSpans([]), []);
});
