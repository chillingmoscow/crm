import test from "node:test";
import assert from "node:assert/strict";
import { pinRejectionReason } from "./pin-rejection.ts";

test("отказ базы в ПИНе — причина, другие ошибки — null", () => {
  assert.equal(pinRejectionReason({ message: "ПИН — 4 цифры" }), "в нём не 4 цифры");
  assert.equal(pinRejectionReason({ message: "Этот ПИН уже занят в заведении" }), "он уже занят в заведении");
  assert.equal(pinRejectionReason({ message: 'duplicate key value violates unique constraint "user_venue_roles_unique"' }), null);
  assert.equal(pinRejectionReason(null), null);
});
