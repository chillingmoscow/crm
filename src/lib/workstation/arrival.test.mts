import { test } from "node:test";
import assert from "node:assert/strict";
import { ARRIVAL_MAX_AGE_MS, parseArrival } from "./arrival.ts";

const base = { x: 10, y: 20, size: 112, initials: "АК", avatarUrl: null, firstName: "Аня", at: 1_000_000 };

test("целый флаг читается как есть", () => {
  assert.deepEqual(parseArrival(JSON.stringify(base), base.at + 500), base);
  const withPhoto = { ...base, avatarUrl: "/_next/image?url=x&w=256&q=75" };
  assert.deepEqual(parseArrival(JSON.stringify(withPhoto), base.at), withPhoto);
});

test("пустой, битый, неполный или старый флаг — null", () => {
  assert.equal(parseArrival(null), null);
  assert.equal(parseArrival("{"), null);
  assert.equal(parseArrival(JSON.stringify({ ...base, x: "10" }), base.at), null);
  assert.equal(parseArrival(JSON.stringify({ ...base, initials: undefined }), base.at), null);
  assert.equal(parseArrival(JSON.stringify({ ...base, avatarUrl: 5 }), base.at), null);
  assert.equal(parseArrival(JSON.stringify(base), base.at + ARRIVAL_MAX_AGE_MS + 1), null);
});
