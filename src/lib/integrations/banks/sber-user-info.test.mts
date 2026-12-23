import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSberIdentity, parseSberUserInfo } from "./sber-user-info.ts";

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const claims = { inn: "0000000000", accounts: [{ accountNumber: "40702810000000000001" }] };
const response = `${b64({ alg: "RS256", typ: "JWT" })}.${b64(claims)}.${b64("signature-fixture")}`;

test("documented compact user-info response and JSON wrapper yield the same account claims", () => {
  assert.deepEqual(parseSberUserInfo(response), claims);
  assert.deepEqual(parseSberUserInfo({ id_token: response }), claims);
  assert.deepEqual(parseSberUserInfo(claims), claims);
});

test("malformed and unsigned bank responses fail without exposing their contents", () => {
  for (const value of ["not-jwt", "a.b.c", `${b64({ alg: "none" })}.${b64(claims)}.c2ln`, `${b64({ alg: "RS256" })}.${b64([])}.c2ln`]) {
    assert.throws(() => parseSberUserInfo(value), { message: "Сбер вернул неизвестный формат сведений о счетах." });
  }
});

test("own-company identity works without account claims but rejects a different company or explicit account denial", () => {
  assert.doesNotThrow(() => assertSberIdentity({ inn: "0000000000" }, "40702810000000000001", "0000000000"));
  assert.throws(() => assertSberIdentity({ inn: "1111111111" }, "40702810000000000001", "0000000000"));
  assert.throws(() => assertSberIdentity({ inn: "0000000000", accounts: [] }, "40702810000000000001", "0000000000"));
  assert.throws(() => assertSberIdentity({ inn: "0000000000" }, "40702810000000000001"));
});
