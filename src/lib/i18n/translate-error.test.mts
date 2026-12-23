import assert from "node:assert/strict";
import { test } from "node:test";

import { translateError } from "./translate-error.ts";

test("короткий пароль: по-русски, с точкой на конце и без", () => {
  const ru = "Минимум 8 символов, среди них буква и цифра.";
  assert.equal(translateError("Password should be at least 8 characters"), ru);
  assert.equal(translateError("Password should be at least 8 characters."), ru);
});

test("обёртка Postgres снимается, незнакомое остаётся как есть", () => {
  assert.equal(translateError("ERROR: Role not found (SQLSTATE P0001)"), "Роль не найдена.");
  assert.equal(translateError("Something new."), "Something new.");
  assert.equal(translateError(null), "");
});
