import { test } from "node:test";
import assert from "node:assert/strict";
import { homeLayout } from "./home-layout.ts";

test("порядок по умолчанию — вариант А: 4 плитки, 3 колонки, выплаты во всю ширину", () => {
  assert.deepEqual(homeLayout(["metrics", "shift", "reservations", "tasks", "payouts"]), {
    tiles: { row: 1, span: 3, count: 4 },
    columns: { row: 2, span: 4, blocks: ["shift", "reservations", "tasks"] },
    payouts: 3,
  });
});

test("без показателей — одна плитка «На смене»; без смены — три денежные плитки и две колонки", () => {
  assert.deepEqual(homeLayout(["shift", "reservations", "tasks"]).tiles, { row: 1, span: 12, count: 1 });
  const noShift = homeLayout(["metrics", "reservations", "tasks", "payouts"]);
  assert.deepEqual(noShift.tiles, { row: 1, span: 4, count: 3 });
  assert.deepEqual(noShift.columns, { row: 2, span: 6, blocks: ["reservations", "tasks"] });
  assert.equal(noShift.payouts, 3);
});

test("колонки — в порядке блоков, одна колонка — во всю ширину", () => {
  assert.deepEqual(homeLayout(["tasks", "metrics", "reservations"]).columns, {
    row: 2,
    span: 6,
    blocks: ["tasks", "reservations"],
  });
  assert.deepEqual(homeLayout(["reservations"]), {
    tiles: null,
    columns: { row: 1, span: 12, blocks: ["reservations"] },
    payouts: null,
  });
});

test("выплаты выше всех колонок — над ними, плитки всё равно сверху", () => {
  assert.deepEqual(homeLayout(["payouts", "metrics", "tasks"]), {
    tiles: { row: 1, span: 4, count: 3 },
    columns: { row: 3, span: 12, blocks: ["tasks"] },
    payouts: 2,
  });
  assert.deepEqual(homeLayout(["tasks", "payouts", "reservations"]).payouts, 2);
});

test("только выплаты или пусто", () => {
  assert.deepEqual(homeLayout(["payouts"]), { tiles: null, columns: null, payouts: 1 });
  assert.deepEqual(homeLayout(["metrics", "payouts"]), { tiles: { row: 1, span: 4, count: 3 }, columns: null, payouts: 2 });
  assert.deepEqual(homeLayout([]), { tiles: null, columns: null, payouts: null });
});
