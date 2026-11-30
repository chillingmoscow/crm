import { test } from "node:test";
import assert from "node:assert/strict";
import { joinContacts, joinName, normalizePlate, normalizePlates, splitContacts, splitName, toE164, withCurrent } from "./options.ts";

test("контакты: телефоны в E.164, остальное — в «Прочее»", () => {
  assert.deepEqual(splitContacts("+7 (916) 111-22-33, @marina_k\n89161112244 рабочий\nMarina@Mail.ru"), {
    phones: ["+79161112233", "+79161112244"],
    emails: ["marina@mail.ru"],
    other: "@marina_k\nрабочий",
  });
  assert.deepEqual(splitContacts(null), { phones: [], emails: [], other: "" });
  assert.deepEqual(splitContacts("9161112233"), { phones: ["+79161112233"], emails: [], other: "" });
  // Повтор номера — один раз.
  assert.deepEqual(splitContacts("89161112233; +79161112233").phones, ["+79161112233"]);
});

test("контакты: обратно в текст, пустое — null", () => {
  assert.equal(joinContacts(["+79161112233"], ["a@b.ru"], "@marina_k"), "+79161112233\na@b.ru\n@marina_k");
  assert.equal(joinContacts([], [], " "), null);
  assert.equal(joinContacts(["+7916"], [], ""), null);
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

test("имя и фамилия: первое слово — имя, остальное — фамилия; обратно — через пробел", () => {
  assert.deepEqual(splitName("Марина Ковалёва"), { first: "Марина", last: "Ковалёва" });
  assert.deepEqual(splitName("  Анна  Мария  Белова "), { first: "Анна", last: "Мария Белова" });
  assert.deepEqual(splitName("Олег"), { first: "Олег", last: "" });
  assert.equal(joinName(" Марина ", " Ковалёва "), "Марина Ковалёва");
  assert.equal(joinName("Олег", ""), "Олег");
});

test("номера машин: заглавными без пробелов, без пустых и повторов", () => {
  assert.equal(normalizePlate(" а123вс 77 "), "А123ВС77");
  assert.deepEqual(normalizePlates(["а123вс77", "А123ВС 77", " ", "o001oo199"]), ["А123ВС77", "O001OO199"]);
});
