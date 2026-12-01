import assert from "node:assert/strict";
import { test } from "node:test";

import { birthdayNow } from "./birthday.ts";

test("праздник — только при первом поздравлении в день рождения", () => {
  assert.equal(birthdayNow({ birthday: true, birthdayFirst: true }), true);
  // Повтор (уже поздравили при входе или в «Отметить приход») — обычное приветствие.
  assert.equal(birthdayNow({ birthday: true, birthdayFirst: false }), false);
  assert.equal(birthdayNow({ birthday: false, birthdayFirst: false }), false);
  // Ответ базы до 487 или без признака — без праздника.
  assert.equal(birthdayNow({ birthday: true }), false);
  assert.equal(birthdayNow({}), false);
  assert.equal(birthdayNow({ birthday: "true", birthdayFirst: "true" }), false);
});
