import assert from "node:assert/strict";
import { test } from "node:test";

import { canPostNow } from "./pending.ts";

const card = (status: string, over = {}) => ({ status, autoPost: false, lastError: null, ...over });

test("провести можно только акт, который дошёл до Quick Resto и не проводится сам", () => {
  assert.equal(canPostNow(card("pending")), true);
  // Проведение оборвалось — его повторяют.
  assert.equal(canPostNow(card("posting")), true);
  for (const status of ["saved", "send_failed", "send_unknown", "posted", "rejected"])
    assert.equal(canPostNow(card(status)), false, status);
  assert.equal(canPostNow(card("pending", { autoPost: true })), false);
  assert.equal(canPostNow(card("pending", { autoPost: true, lastError: "Нет ответа" })), true);
});
