import { test } from "node:test";
import assert from "node:assert/strict";

import { markNewsDue, takeNewsDue } from "./news-flag.ts";

const store = new Map<string, string>();
(globalThis as { window?: unknown }).window = {
  sessionStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
};

test("свежий флаг читается один раз", () => {
  markNewsDue();
  assert.equal(takeNewsDue(), true);
  assert.equal(takeNewsDue(), false);
});

test("старый и испорченный — нет", () => {
  markNewsDue();
  assert.equal(takeNewsDue(Date.now() + 61_000), false);
  store.set("ws_news_due", "abc");
  assert.equal(takeNewsDue(), false);
});
