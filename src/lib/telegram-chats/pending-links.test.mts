import assert from "node:assert/strict";
import test from "node:test";
import { withPendingLinks, type ChatStatus } from "./summary.ts";

const chat = (chat_id: string, archived_at: string | null = null) => ({ chat_id, title: chat_id, invite: true, role_ids: [], archived_at });
const status = (chatId: string): ChatStatus => ({ chatId, title: chatId, expected: true, extra: false, state: "absent", confirmedAt: null });

test("чат с запретом и неотозванной ссылкой не пропадает из карточки", () => {
  const list = withPendingLinks(
    [status("a"), status("b")],
    [chat("a"), chat("b"), chat("c"), chat("d", "2030-01-01")],
    [],
    "u",
    new Set(["a", "c", "d"]),
    new Set(["a", "b", "c", "d"]),
  );
  assert.deepEqual(list.map((c) => [c.chatId, !!c.linkLeft, c.expected]), [["a", true, true], ["b", false, true], ["c", true, false]]);
});

test("запрет без ссылки ничего не добавляет", () => {
  assert.deepEqual(withPendingLinks([], [chat("a")], [], "u", new Set(["a"]), new Set()), []);
});
