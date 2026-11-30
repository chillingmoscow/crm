import { test } from "node:test";
import assert from "node:assert/strict";
import { joinContacts, splitContacts, toE164, withCurrent } from "./options.ts";

test("контакты: телефоны в E.164, остальное — в «Прочее»", () => {
  assert.deepEqual(splitContacts("+7 (916) 111-22-33, @marina_k\n89161112244 рабочий"), {
    phones: ["+79161112233", "+79161112244"],
    other: "@marina_k\nрабочий",
  });
  assert.deepEqual(splitContacts(null), { phones: [], other: "" });
  assert.deepEqual(splitContacts("9161112233"), { phones: ["+79161112233"], other: "" });
  // Повтор номера — один раз.
  assert.deepEqual(splitContacts("89161112233; +79161112233").phones, ["+79161112233"]);
});

test("контакты: обратно в текст, пустое — null", () => {
  assert.equal(joinContacts(["+79161112233"], "@marina_k"), "+79161112233\n@marina_k");
  assert.equal(joinContacts([], " "), null);
  assert.equal(joinContacts(["+7916"], ""), null);
});

test("телефон: 10 и 11 цифр, иначе null", () => {
  assert.equal(toE164("8 916 111 22 33"), "+79161112233");
  assert.equal(toE164("916-111-22-33"), "+79161112233");
  assert.equal(toE164("12345"), null);
});

test("варианты: старое значение не из списка остаётся выбираемым", () => {
  assert.deepEqual(withCurrent(["А", "Б"], ["В", "А"]), ["А", "Б", "В"]);
  assert.deepEqual(withCurrent(["А"], "Б"), ["А", "Б"]);
  assert.deepEqual(withCurrent(["А"], null), ["А"]);
});
