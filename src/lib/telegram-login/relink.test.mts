import assert from "node:assert/strict";
import test from "node:test";

import { cleanUpOldAccount } from "./relink.ts";

function setup(over: { failed?: Record<string, number>; revokeThrows?: string; removeThrows?: string } = {}) {
  const log: string[] = [];
  const run = (removeOld: string | null) =>
    cleanUpOldAccount({
      accountIds: ["a", "b"],
      removeOld,
      revokeLinks: async (account) => {
        log.push(`links:${account}`);
        if (over.revokeThrows === account) throw new Error("сбой");
        return { failed: over.failed?.[account] ?? 0 };
      },
      removeFromChats: async (account, id) => {
        log.push(`chats:${account}:${id}`);
        if (over.removeThrows === account) throw new Error("сбой");
      },
      onError: () => undefined,
    });
  return { log, run };
}

test("прежний аккаунт не убираем — ссылки всё равно отзываем во всех организациях", async () => {
  const { log, run } = setup();
  assert.deepEqual(await run(null), { chatsFailed: false, linksFailed: false });
  assert.deepEqual(log, ["links:a", "links:b"]);
});

test("в каждой организации сначала ссылки, потом чаты", async () => {
  const { log, run } = setup();
  await run("100");
  assert.deepEqual(log, ["links:a", "chats:a:100", "links:b", "chats:b:100"]);
});

test("сбой в одной организации не останавливает остальное и попадает в итог", async () => {
  for (const over of [{ failed: { a: 1 } }, { revokeThrows: "a" }]) {
    const { log, run } = setup(over);
    assert.deepEqual(await run("100"), { chatsFailed: false, linksFailed: true });
    assert.equal(log.length, 4);
  }
  const { log, run } = setup({ removeThrows: "a" });
  assert.deepEqual(await run("100"), { chatsFailed: true, linksFailed: false });
  assert.equal(log.length, 4);
});
