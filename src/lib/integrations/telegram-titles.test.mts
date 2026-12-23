import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveChatTitles } from "./telegram-titles.ts";

const row = { default_chat_id: "-1", default_chat_title: null, candidate_chat_id: "-2", candidate_chat_title: null };

test("спрашивает каждый чат без названия один раз и отдаёт, что запомнить", async () => {
  const asked: string[] = [];
  const result = await resolveChatTitles(row, "-1", async (id) => { asked.push(id); return `Чат ${id}`; });
  assert.deepEqual(asked.sort(), ["-1", "-2"]);
  assert.equal(result.fines, "Чат -1");
  assert.deepEqual(result.save, [
    { column: "default", chatId: "-1", title: "Чат -1" },
    { column: "candidate", chatId: "-2", title: "Чат -2" },
  ]);
});

test("известные названия не спрашивает и не переписывает", async () => {
  const result = await resolveChatTitles(
    { ...row, default_chat_title: "Отчёты", candidate_chat_title: "Анкеты" },
    "-2",
    async () => { throw new Error("не должен спрашивать"); },
  );
  assert.deepEqual(result, { default: "Отчёты", candidate: "Анкеты", fines: "Анкеты", save: [] });
});

test("сбой Telegram не роняет остальные и ничего не запоминает", async () => {
  const result = await resolveChatTitles(row, "-3", async (id) => {
    if (id === "-2") return "Анкеты";
    throw new Error("нет связи");
  });
  assert.equal(result.default, null);
  assert.equal(result.fines, null);
  assert.deepEqual(result.save, [{ column: "candidate", chatId: "-2", title: "Анкеты" }]);
});
