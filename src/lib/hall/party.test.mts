import { test } from "node:test";
import assert from "node:assert/strict";

import { parsePartyInput } from "./party.ts";

test("parsePartyInput: пусто и буквы — нет числа, 0 — 1, больше максимума — максимум", () => {
  assert.equal(parsePartyInput("", 500), null);
  assert.equal(parsePartyInput("   ", 500), null);
  assert.equal(parsePartyInput("0", 500), 1);
  assert.equal(parsePartyInput("12", 500), 12);
  assert.equal(parsePartyInput(" 12 ", 60), 12);
  assert.equal(parsePartyInput("999", 500), 500);
  assert.equal(parsePartyInput("61", 60), 60);
  assert.equal(parsePartyInput("1а", 500), null);
  assert.equal(parsePartyInput("-3", 500), null);
  assert.equal(parsePartyInput("1.5", 500), null);
});
