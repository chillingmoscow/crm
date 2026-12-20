import { test } from "node:test";
import assert from "node:assert/strict";

import { createValueStore } from "./value-store.ts";

test("хранилище значения: подписчики узнают только о настоящем изменении", () => {
  const store = createValueStore(1);
  let calls = 0;
  const off = store.subscribe(() => {
    calls += 1;
  });
  store.set(1);
  assert.equal(calls, 0, "то же значение (опрос без изменений) — никого не будим");
  store.set(2);
  assert.equal(calls, 1);
  assert.equal(store.get(), 2);
  off();
  store.set(3);
  assert.equal(calls, 1, "после отписки — тишина");
  assert.equal(store.get(), 3);
});
