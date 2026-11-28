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
test("firstPhoneKey does not build keys from dates, times, amounts", () => {
  for (const t of [
    "чек 4 850 ₽ 12 03 2026 18 30", "12 03 2026 18 30", "брони 12 03 2026 1830",
    "15 03 2026 19 00 6 чел", "1 2 3 4 5 6 7 8 9 0", "12 3456 7890", "стол 12 15 человек 2025",
  ]) assert.equal(firstPhoneKey(t), null, t);
});
test("firstPhoneKey accepts a standalone number among other numbers", () => {
  assert.equal(firstPhoneKey("89164824218 (основной) 2 9031234567"), "9164824218");
  assert.equal(firstPhoneKey("+7 (916) 482-42-18"), "9164824218");
  assert.equal(firstPhoneKey("916 482 42 18"), "9164824218");
  assert.equal(firstPhoneKey("+7(916)482-42-18"), "9164824218");
});
test("prefix plus solid mobile", () => {
  assert.equal(firstPhoneKey("+7 9164824218"), "9164824218");
  assert.equal(firstPhoneKey("8 9164824218"), "9164824218");
});
test("firstPhoneKey rejects bare 10-digit runs with non-RU first digit", () => {
  assert.equal(firstPhoneKey("чек 1203202618"), null);
  assert.equal(firstPhoneKey("заказ 0320261830"), null);
  assert.equal(firstPhoneKey("2 9164824218"), "9164824218");
  assert.equal(firstPhoneKey("Москва 8 495 123-45-67"), "4951234567");
});
test("prefix plus city code group", () => {
  assert.equal(firstPhoneKey("8 495 123-45-67"), "4951234567");
  assert.equal(firstPhoneKey("8 (812) 555-12-34"), "8125551234");
});
test("grouped joins need a real layout and prefix for landlines", () => {
  assert.equal(firstPhoneKey("912 3 4 5 6 7 8"), null);
  assert.equal(firstPhoneKey("495 123 45 67"), null);
  assert.equal(firstPhoneKey("Москва 495 123-45-67"), null);
  assert.equal(firstPhoneKey("8 495 123 45 67"), "4951234567");
  assert.equal(firstPhoneKey("916 482 4218"), "9164824218");
  assert.equal(firstPhoneKey("916 4824218"), "9164824218");
});
