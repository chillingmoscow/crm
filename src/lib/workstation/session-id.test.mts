import { test } from "node:test";
import assert from "node:assert/strict";
import { sessionIdFromAccessToken } from "./key.ts";

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

test("sessionIdFromAccessToken достаёт session_id из payload", () => {
  const id = "0b9e6f3a-2c4d-4e5f-8a9b-1c2d3e4f5a6b";
  const token = `${b64({ alg: "HS256" })}.${b64({ sub: "u", session_id: id })}.sig`;
  assert.equal(sessionIdFromAccessToken(token), id);
});

test("sessionIdFromAccessToken на мусоре — null", () => {
  assert.equal(sessionIdFromAccessToken(""), null);
  assert.equal(sessionIdFromAccessToken("garbage"), null);
  assert.equal(sessionIdFromAccessToken("a.!!!.c"), null);
  assert.equal(sessionIdFromAccessToken(`h.${b64({ sub: "u" })}.s`), null);
  assert.equal(sessionIdFromAccessToken(`h.${b64({ session_id: 42 })}.s`), null);
  assert.equal(sessionIdFromAccessToken(`h.${b64(null)}.s`), null);
});
