import assert from "node:assert/strict";
import test from "node:test";

import { createAttempts, createLibraryLoader } from "./client.ts";

test("ответ прежней попытки не доходит: ни до успеха новой, ни после", () => {
  const attempts = createAttempts();
  const seen: string[] = [];
  const first = attempts.start((r: string) => seen.push(`1:${r}`));
  const second = attempts.start((r: string) => seen.push(`2:${r}`));
  first("popup_closed");
  second("token");
  first("popup_closed");
  assert.deepEqual(seen, ["2:token"]);
});

test("попытка отвечает один раз; после cancel — ни разу", () => {
  const attempts = createAttempts();
  const seen: string[] = [];
  const done = attempts.start((r: string) => seen.push(r));
  done("token");
  done("popup_closed");
  const cancelled = attempts.start((r: string) => seen.push(r));
  attempts.cancel();
  cancelled("popup_closed");
  assert.deepEqual(seen, ["token"]);
});

function fakeScript() {
  const state = { ready: false, removed: 0, injected: 0, onload: () => {}, onerror: () => {} };
  const load = createLibraryLoader({
    isReady: () => state.ready,
    timeoutMs: 20,
    inject: (onload, onerror) => {
      state.injected += 1;
      Object.assign(state, { onload, onerror });
      return () => { state.removed += 1; };
    },
  });
  return { state, load };
}

test("библиотека загружается один раз на всех", async () => {
  const { state, load } = fakeScript();
  const both = Promise.all([load(), load()]);
  state.ready = true;
  state.onload();
  await both;
  await load();
  assert.equal(state.injected, 1);
});

for (const [name, fail] of [
  ["ошибка загрузки", (s: ReturnType<typeof fakeScript>["state"]) => s.onerror()],
  ["файл пришёл без Telegram.Login", (s: ReturnType<typeof fakeScript>["state"]) => s.onload()],
  ["долго не отвечает", () => {}],
] as const) {
  test(`${name}: сбой виден, следующий вызов пробует снова`, async () => {
    const { state, load } = fakeScript();
    const attempt = load();
    fail(state);
    await assert.rejects(attempt, /Не удалось загрузить вход Telegram/);
    assert.equal(state.removed, 1);
    const again = load();
    state.ready = true;
    state.onload();
    await again;
    assert.equal(state.injected, 2);
  });
}
