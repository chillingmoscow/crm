import assert from "node:assert/strict";
import test from "node:test";
import { mergeGuestData, namesMatch, normalizeNameTokens, phoneKey } from "./merge-rules.ts";

test("normalizeNameTokens", () => {
  assert.deepEqual(normalizeNameTokens("  Алёна-Мария  Смирнова! "), ["алена", "мария", "смирнова"]);
  assert.deepEqual(normalizeNameTokens(null), []);
  assert.deepEqual(normalizeNameTokens("Але\u0308на"), ["алена"]);
  assert.equal(namesMatch("Але\u0308на", "Алена Смирнова"), true);
});

test("namesMatch", () => {
  assert.equal(namesMatch("Иван", "Иван Петров"), true);
  assert.equal(namesMatch("Петров Иван", "иван  петров"), true);
  assert.equal(namesMatch("Алёна", "Алена Смирнова"), true);
  assert.equal(namesMatch("Иван", "Мария"), false);
  assert.equal(namesMatch("Саша", "Александр"), false);
  assert.equal(namesMatch("", "Иван"), false);
  assert.equal(namesMatch(null, undefined), false);
  assert.equal(namesMatch("Иван Петров", "Иван Сидоров"), false);
});

test("mergeGuestData", () => {
  assert.deepEqual(
    mergeGuestData(
      { name: "Иван", work: "", hobbies: ["Футбол"], day: null },
      { name: "Ваня", work: "Яндекс", hobbies: ["Кино", "Футбол"], day: 3, month: 12, year: 1990 },
    ),
    { name: "Иван", work: "Яндекс", hobbies: ["Футбол", "Кино"], day: 3, month: 12, year: 1990 },
  );
  assert.deepEqual(mergeGuestData({ day: 1, month: 2 }, { day: 3, month: 4, year: 1990 }), { day: 1, month: 2 });
});

test("mergeGuestData: признаки и контакты", () => {
  assert.deepEqual(
    mergeGuestData({ regular: false, recognized: true }, { regular: true, recognized: false }),
    { regular: true, recognized: true },
  );
  assert.deepEqual(
    mergeGuestData({ contacts: "+7 916 123-45-67\ntg @ivan" }, { contacts: "8 (916) 123-45-67\nTG @IVAN\n+7 926 000-11-22" }),
    { contacts: "+7 916 123-45-67\ntg @ivan\n+7 926 000-11-22" },
  );
  assert.deepEqual(mergeGuestData({ contacts: "  " }, { contacts: "+7 926 000-11-22" }), { contacts: "+7 926 000-11-22" });
});

test("mergeGuestData: пустота как в Postgres trim", () => {
  // NBSP — не пробел для trim() в Postgres: значение считается заполненным.
  assert.deepEqual(mergeGuestData({ work: "\u00a0" }, { work: "Яндекс" }), { work: "\u00a0" });
  assert.deepEqual(mergeGuestData({ work: "   " }, { work: "Яндекс" }), { work: "Яндекс" });
});

test("phoneKey junk", () => {
  assert.equal(phoneKey("+7 (916) 123-45-67 жена"), "9161234567");
  assert.equal(phoneKey("89161234567"), "9161234567");
  assert.equal(phoneKey("нет"), null);
  assert.equal(phoneKey("1234567"), null);
});
