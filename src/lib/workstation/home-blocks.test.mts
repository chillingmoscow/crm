import { test } from "node:test";
import assert from "node:assert/strict";
import { HOME_BLOCKS, enabledHomeBlocks, normalizeHomeBlocks } from "./home-blocks.ts";

test("нет настройки — все пять блоков по порядку, включены", () => {
  assert.deepEqual(
    normalizeHomeBlocks(null),
    HOME_BLOCKS.map((block) => ({ block, enabled: true })),
  );
  assert.deepEqual([...HOME_BLOCKS], ["metrics", "shift", "reservations", "tasks", "payouts"]);
});

test("неизвестный и дубль отброшены, недостающие — в конец включёнными", () => {
  const out = normalizeHomeBlocks([
    { block: "tasks", enabled: false },
    { block: "news", enabled: true },
    { block: "metrics", enabled: true },
    { block: "tasks", enabled: true },
  ]);
  assert.deepEqual(out, [
    { block: "tasks", enabled: false },
    { block: "metrics", enabled: true },
    { block: "shift", enabled: true },
    { block: "reservations", enabled: true },
    { block: "payouts", enabled: true },
  ]);
});

test("мусор вместо настройки — значения по умолчанию", () => {
  assert.equal(normalizeHomeBlocks("x").length, 5);
  assert.equal(normalizeHomeBlocks([null, 1, {}]).length, 5);
});

test("enabledHomeBlocks пропускает выключенные", () => {
  assert.deepEqual(enabledHomeBlocks([{ block: "payouts", enabled: false }]), [
    "metrics",
    "shift",
    "reservations",
    "tasks",
  ]);
});
