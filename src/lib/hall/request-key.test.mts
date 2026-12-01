import { test } from "node:test";
import assert from "node:assert/strict";
import { seatAlertRequest } from "./request-key.ts";

const R = "6f1c1c1e-1111-4222-8333-444455556666";
const U = "aaaaaaaa-0000-0000-0000-000000000001";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test("ключ посадки из подсказки: один и тот же на повтор, вид UUID v5", () => {
  const k = seatAlertRequest(R, 3, U);
  assert.equal(seatAlertRequest(R, 3, U), k);
  assert.match(k, UUID);
});

test("ключ посадки: другая ревизия, сотрудник или резерв — другой ключ", () => {
  const k = seatAlertRequest(R, 3, U);
  assert.notEqual(seatAlertRequest(R, 4, U), k);
  assert.notEqual(seatAlertRequest(R, 3, "bbbbbbbb-0000-0000-0000-000000000002"), k);
  assert.notEqual(seatAlertRequest("6f1c1c1e-1111-4222-8333-444455556667", 3, U), k);
});
