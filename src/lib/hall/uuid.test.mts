import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUuid } from "./uuid.ts";

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test("randomUuid: v4 even without crypto.randomUUID (http on the venue LAN)", () => {
  assert.match(randomUuid(), V4);
  const original = globalThis.crypto.randomUUID;
  try {
    Object.defineProperty(globalThis.crypto, "randomUUID", { value: undefined, configurable: true });
    const a = randomUuid();
    const b = randomUuid();
    assert.match(a, V4);
    assert.notEqual(a, b);
  } finally {
    Object.defineProperty(globalThis.crypto, "randomUUID", { value: original, configurable: true });
  }
});
