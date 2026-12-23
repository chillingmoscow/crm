import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";

import { isTelegramSecret, newTelegramSecret, telegramNonce } from "./nonce.ts";

test("nonce — sha256 секрета: сам он за секрет не сойдёт", () => {
  const secret = newTelegramSecret();
  const nonce = telegramNonce(secret);
  assert.equal(nonce, createHash("sha256").update(secret).digest("base64url"));
  assert.notEqual(telegramNonce(nonce), nonce);
  assert.notEqual(newTelegramSecret(), secret);
});

test("секретом считается только значение нашего вида", () => {
  assert.equal(isTelegramSecret(newTelegramSecret()), true);
  for (const value of [undefined, "", "short", "a".repeat(44), `${"a".repeat(42)}!`]) assert.equal(isTelegramSecret(value), false);
});
