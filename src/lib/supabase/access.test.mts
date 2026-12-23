import { test } from "node:test";
import assert from "node:assert/strict";

import { AccessUnavailableError, readAccess, UNAVAILABLE_DIGEST } from "./access.ts";

const now = async () => {};
type Answer = Awaited<ReturnType<Parameters<typeof readAccess>[0]>>;

function source(...answers: (Answer | Error)[]) {
  let calls = 0;
  const read = async () => {
    const answer = answers[Math.min(calls, answers.length - 1)];
    calls += 1;
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { read, calls: () => calls };
}

const down: Answer = { data: null, error: { code: "", message: "TypeError: fetch failed" }, status: 0 };

test("ответ отдаётся с первого раза", async () => {
  const s = source({ data: ["a"], error: null, status: 200 });
  assert.deepEqual(await readAccess(s.read, now), ["a"]);
  assert.equal(s.calls(), 1);
});

test("пустой список — это ответ, а не сбой", async () => {
  const s = source({ data: [], error: null, status: 200 });
  assert.deepEqual(await readAccess(s.read, now), []);
});

test("короткий сбой переживаем повтором", async () => {
  const s = source(down, { data: ["a"], error: null, status: 200 });
  assert.deepEqual(await readAccess(s.read, now), ["a"]);
  assert.equal(s.calls(), 2);
});

test("сбой дважды — ошибка с меткой, а не «прав нет»", async () => {
  for (const answer of [down, new Error("socket"), { data: null, error: { code: "57014" }, status: 500 }]) {
    await assert.rejects(readAccess(source(answer).read, now), (error: unknown) => {
      assert.ok(error instanceof AccessUnavailableError);
      assert.equal(error.digest, UNAVAILABLE_DIGEST);
      return true;
    });
  }
});

test("нет входа или вход истёк — null без повтора", async () => {
  for (const answer of [
    { data: null, error: { code: "42501" }, status: 401 },
    { data: null, error: { code: "PGRST301" }, status: 401 },
    { data: null, error: { code: "42501" }, status: 403 },
  ]) {
    const s = source(answer);
    assert.equal(await readAccess(s.read, now), null);
    assert.equal(s.calls(), 1);
  }
});
