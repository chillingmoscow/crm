import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";

import { verifyTelegramToken } from "./verify.ts";

const NOW = 1_800_000_000;
const CLIENT_ID = "1000001";
const NONCE = "nonce-from-cookie";

const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const stranger = generateKeyPairSync("rsa", { modulusLength: 2048 });
const keys = [{ ...pair.publicKey.export({ format: "jwk" }), kid: "k1" } as JsonWebKey];

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

function token(
  claims: Record<string, unknown> = {},
  header: Record<string, unknown> = {},
  privateKey: KeyObject = pair.privateKey,
) {
  const head = encode({ alg: "RS256", typ: "JWT", kid: "k1", ...header });
  const body = encode({ iss: "https://oauth.telegram.org", aud: CLIENT_ID, iat: NOW - 5, exp: NOW + 60, id: 987654321, nonce: NONCE, ...claims });
  const signature = sign("RSA-SHA256", Buffer.from(`${head}.${body}`), privateKey).toString("base64url");
  return `${head}.${body}.${signature}`;
}

const verify = (value: string) => verifyTelegramToken(value, { clientId: CLIENT_ID, keys, nonce: NONCE, nowSeconds: NOW });

test("верный токен отдаёт числовой id строкой", () => {
  assert.deepEqual(verify(token()), { id: "987654321" });
});

test("aud числом и id строкой тоже принимаются", () => {
  assert.deepEqual(verify(token({ aud: Number(CLIENT_ID), id: "987654321" })), { id: "987654321" });
});

test("id из 15 цифр принимается", () => {
  assert.deepEqual(verify(token({ id: 999_999_999_999_999 })), { id: "999999999999999" });
});

test("чужая подпись", () => {
  assert.equal(verify(token({}, {}, stranger.privateKey)), null);
});

test("подменённые после подписи данные", () => {
  const [head, , signature] = token().split(".");
  const forged = encode({ iss: "https://oauth.telegram.org", aud: CLIENT_ID, iat: NOW - 5, exp: NOW + 60, id: 1, nonce: NONCE });
  assert.equal(verify(`${head}.${forged}.${signature}`), null);
});

test("aud другого бота", () => {
  assert.equal(verify(token({ aud: "2000002" })), null);
  assert.equal(verify(token({ aud: undefined })), null);
});

test("пустой Client ID не совпадает ни с чем", () => {
  assert.equal(verifyTelegramToken(token({ aud: "" }), { clientId: "", keys, nonce: NONCE, nowSeconds: NOW }), null);
});

test("чужой issuer", () => {
  assert.equal(verify(token({ iss: "https://example.com" })), null);
});

test("просроченный или без срока", () => {
  assert.equal(verify(token({ exp: NOW })), null);
  assert.equal(verify(token({ exp: NOW - 1 })), null);
  assert.equal(verify(token({ exp: undefined })), null);
  assert.equal(verify(token({ exp: String(NOW + 60) })), null);
});

test("выдан больше 10 минут назад или без времени выдачи", () => {
  assert.deepEqual(verify(token({ iat: NOW - 600 })), { id: "987654321" });
  assert.equal(verify(token({ iat: NOW - 601 })), null);
  assert.equal(verify(token({ iat: undefined })), null);
  assert.equal(verify(token({ iat: String(NOW) })), null);
});

test("alg none и любой алгоритм кроме RS256", () => {
  const [, body] = token().split(".");
  assert.equal(verify(`${encode({ alg: "none", kid: "k1" })}.${body}.`), null);
  assert.equal(verify(token({}, { alg: "HS256" })), null);
});

test("неизвестный или пропущенный kid", () => {
  assert.equal(verify(token({}, { kid: "k2" })), null);
  assert.equal(verify(token({}, { kid: undefined })), null);
});

test("без id или id не из 1–15 цифр", () => {
  for (const id of [undefined, null, "", "abc", -5, 0, 1.5, "1234567890123456", 1_234_567_890_123_456]) {
    assert.equal(verify(token({ id })), null, `id=${String(id)}`);
  }
});

test("мусор вместо токена или ключа", () => {
  for (const value of ["", "a.b", "a.b.c", "a.b.c.d", `${encode(null)}.${encode(null)}.x`]) {
    assert.equal(verify(value), null, value);
  }
  const broken = [{ kty: "RSA", kid: "k1" } as JsonWebKey];
  assert.equal(verifyTelegramToken(token(), { clientId: CLIENT_ID, keys: broken, nonce: NONCE, nowSeconds: NOW }), null);
});

test("токен не строкой даёт null, а не исключение", () => {
  for (const value of [undefined, null, 1, {}, [token()]]) {
    assert.equal(verify(value as unknown as string), null, String(value));
  }
});

test("aud массивом не принимается", () => {
  assert.equal(verify(token({ aud: [CLIENT_ID] })), null);
  assert.equal(verify(token({ aud: [Number(CLIENT_ID)] })), null);
});

test("nonce обязателен и должен совпасть с выданным", () => {
  assert.equal(verify(token({ nonce: "other" })), null);
  assert.equal(verify(token({ nonce: undefined })), null);
  assert.equal(verify(token({ nonce: [NONCE] })), null);
});

test("без выданного nonce токен не принимается, даже если nonce в нём пуст", () => {
  for (const nonce of ["", undefined as unknown as string]) {
    assert.equal(verifyTelegramToken(token({ nonce }), { clientId: CLIENT_ID, keys, nonce, nowSeconds: NOW }), null);
  }
});
