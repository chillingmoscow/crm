import assert from "node:assert/strict";
import test from "node:test";

import { daySearchText } from "./format.ts";

test("день находится, как бы его ни набрали", () => {
  const text = daySearchText("2026-11-16");
  for (const query of ["16.11", "16.11.2026", "16 ноя", "16 ноября", "16 ноября 2026", "пн", "понедельник"]) {
    assert.ok(text.includes(query), `${query}: ${text}`);
  }
  assert.ok(!text.includes("17"));
  assert.ok(!text.includes("вт"));
});

test("май и чужой год", () => {
  const text = daySearchText("2025-05-09");
  for (const query of ["9 мая", "09.05.2025", "2025", "пт"]) assert.ok(text.includes(query), query);
});
