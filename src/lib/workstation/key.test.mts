import { test } from "node:test";
import assert from "node:assert/strict";
import {
  WS_KEY_COOKIE,
  WS_KEY_MAX_AGE,
  formatStationCookie,
  hashSecret,
  newSecret,
  parseStationCookie,
  stationCookieOptions,
} from "./key.ts";

const UUID = "3f2b8c1e-9d4a-4e6b-8a7c-1b2d3e4f5a6b";

test("константы cookie", () => {
  assert.equal(WS_KEY_COOKIE, "ws_key");
  assert.equal(WS_KEY_MAX_AGE, 400 * 24 * 60 * 60);
});

test("hashSecret — sha256 hex", () => {
  assert.equal(
    hashSecret("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
});

test("parseStationCookie разбирает то, что собрал formatStationCookie", () => {
  const secret = newSecret();
  assert.deepEqual(parseStationCookie(formatStationCookie(UUID, secret)), {
    stationId: UUID,
    secret,
  });
});

test("parseStationCookie отвергает мусор", () => {
  assert.equal(parseStationCookie(undefined), null);
  assert.equal(parseStationCookie(""), null);
  assert.equal(parseStationCookie("x"), null);
  assert.equal(parseStationCookie("not-uuid.s"), null);
  assert.equal(parseStationCookie(UUID + "."), null);
  assert.equal(parseStationCookie("." + newSecret()), null);
});

test("newSecret — 43 символа base64url, каждый раз новый", () => {
  const a = newSecret();
  const b = newSecret();
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.match(b, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a, b);
});

test("stationCookieOptions", () => {
  const opts = stationCookieOptions();
  assert.equal(opts.httpOnly, true);
  assert.equal(opts.sameSite, "lax");
  assert.equal(opts.path, "/");
  assert.equal(opts.maxAge, WS_KEY_MAX_AGE);
  assert.equal(opts.secure, process.env.NODE_ENV === "production");
});

test("parseStationCookie из cookie-names — тот же разбор, что видит middleware", async () => {
  const edge = await import("./cookie-names.ts");
  assert.equal(edge.parseStationCookie("bogus"), null);
  assert.equal(edge.parseStationCookie("00000000-0000-0000-0000-000000000000"), null);
  assert.deepEqual(edge.parseStationCookie("00000000-0000-0000-0000-000000000000.s"), {
    stationId: "00000000-0000-0000-0000-000000000000",
    secret: "s",
  });
});
