import { test } from "node:test";
import assert from "node:assert/strict";

import { homeLayout } from "./layout.ts";

const none = { week: false, shift: false, attention: false, celebrations: false };

test("сотрудник без прав на заведение: своё сверху", () => {
  assert.equal(homeLayout(none).personalFirst, true);
});

test("право на акты инвентаризации не делает сотрудника управляющим", () => {
  assert.equal(homeLayout({ ...none, attention: true }).personalFirst, true);
});

test("доступ к карточкам команды без смен и показателей: своё сверху", () => {
  assert.equal(homeLayout({ ...none, attention: true, celebrations: true }).personalFirst, true);
});

test("кто видит показатели недели или смену, тому сначала заведение", () => {
  assert.equal(homeLayout({ ...none, week: true }).personalFirst, false);
  assert.equal(homeLayout({ ...none, shift: true }).personalFirst, false);
});
