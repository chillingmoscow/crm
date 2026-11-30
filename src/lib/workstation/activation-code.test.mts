import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeActivationCode } from "./activation-code.ts";

test("шесть цифр, пробелы и дефисы убираются", () => {
  assert.equal(normalizeActivationCode("482915"), "482915");
  assert.equal(normalizeActivationCode(" 482 915 "), "482915");
  assert.equal(normalizeActivationCode("482-915"), "482915");
});

test("не шесть цифр или не цифры — null", () => {
  assert.equal(normalizeActivationCode("48291"), null);
  assert.equal(normalizeActivationCode("4829150"), null);
  assert.equal(normalizeActivationCode("abc123"), null);
  assert.equal(normalizeActivationCode(""), null);
});
