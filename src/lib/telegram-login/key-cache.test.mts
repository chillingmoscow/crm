import assert from "node:assert/strict";
import test from "node:test";

import { createKeyCache } from "./key-cache.ts";

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;

function setup() {
  const state = { now: 0, calls: 0, fail: false };
  const load = createKeyCache({
    now: () => state.now,
    onStale: () => undefined,
    fetchKeys: async () => {
      state.calls += 1;
      if (state.fail) throw new Error("нет связи");
      return [{ kid: `k${state.calls}` } as JsonWebKey];
    },
  });
  return { state, load };
}

test("ключи берутся из кэша, пока он свежий", async () => {
  const { state, load } = setup();
  const first = await load(HOUR);
  state.now = HOUR - 1;
  assert.equal(await load(HOUR), first);
  state.now = HOUR;
  assert.notEqual(await load(HOUR), first);
  assert.equal(state.calls, 2);
});

test("обновить не вышло — работают просроченные ключи, следующая попытка через минуту", async () => {
  const { state, load } = setup();
  const first = await load(HOUR);
  state.now = 2 * HOUR;
  state.fail = true;
  assert.equal(await load(HOUR), first);
  assert.equal(await load(MINUTE), first);
  assert.equal(state.calls, 2);
  state.now += MINUTE;
  state.fail = false;
  assert.notEqual(await load(HOUR), first);
});

test("ключей ещё не было — сбой виден, следующий вызов пробует снова", async () => {
  const { state, load } = setup();
  state.fail = true;
  await assert.rejects(load(HOUR), /нет связи/);
  state.fail = false;
  assert.equal((await load(HOUR)).length, 1);
});
