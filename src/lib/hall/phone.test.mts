import { test } from "node:test";
import assert from "node:assert/strict";
import { phoneKey, firstPhoneKey } from "./phone.ts";

test("phoneKey normalizes", () => {
  assert.equal(phoneKey("8 916 482-42-18"), "9164824218");
  assert.equal(phoneKey("+7 (916) 4824218"), "9164824218");
  assert.equal(phoneKey("79164824218"), "9164824218");
});
test("phoneKey rejects non-phones", () => {
  assert.equal(phoneKey("@igor"), null);
  assert.equal(phoneKey("12345"), null);
  assert.equal(phoneKey(null), null);
});
test("phoneKey rejects over-long", () => {
  assert.equal(phoneKey("891648242181234"), null);
});
test("phoneKey rejects foreign", () => {
  assert.equal(phoneKey("+44 20 7946 0958"), null);
});
test("firstPhoneKey picks first valid", () => {
  assert.equal(firstPhoneKey("Игорь 8 916 482-42-18, жена +7 903 255 55 01"), "9164824218");
});
test("firstPhoneKey none", () => {
  assert.equal(firstPhoneKey("@igor, без телефона"), null);
  assert.equal(firstPhoneKey(null), null);
});
test("firstPhoneKey splits space-joined groups", () => {
  assert.equal(firstPhoneKey("8 916 482-42-18 8 903 255 55 01"), "9164824218");
  assert.equal(firstPhoneKey("8 916 482-42-18 2 гостя"), "9164824218");
  assert.equal(firstPhoneKey("стол 5 8 916 482-42-18"), "9164824218");
  assert.equal(firstPhoneKey("891648242181234"), null);
});
