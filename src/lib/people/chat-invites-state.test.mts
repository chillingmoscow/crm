import assert from "node:assert/strict";
import test from "node:test";
import { invitesInProgress, sentByBot } from "./chat-invites-state.ts";

test("ссылки, которые сотрудник взял сам, разосланными не считаются", () => {
  const rows = [
    { chat_id: "c3", event_key: "self:u:c3:1", created_at: "2030-01-03T00:00:00Z" },
    { chat_id: "c1", event_key: "hire:1", created_at: "2030-01-01T00:00:00Z" },
    { chat_id: "c2", event_key: "hire:1", created_at: "2030-01-01T00:00:05Z" },
    { chat_id: "*message*", event_key: "hire:1", created_at: "2030-01-01T00:00:06Z" },
  ];
  assert.deepEqual(sentByBot(rows), { sentAt: "2030-01-01T00:00:05Z", chats: 2 });
  assert.deepEqual(sentByBot(rows.slice(0, 1)), { sentAt: null, chats: 0 });
});

test("число чатов — из последней отправки, к которой относится дата", () => {
  assert.deepEqual(
    sentByBot([
      { chat_id: "c1", event_key: "hire:1", created_at: "2030-01-01T00:00:00Z" },
      { chat_id: "c2", event_key: "hire:1", created_at: "2030-01-01T00:00:00Z" },
      { chat_id: "c1", event_key: "chat:u:c1:5", created_at: "2030-01-05T00:00:00Z" },
    ]),
    { sentAt: "2030-01-05T00:00:00Z", chats: 1 },
  );
});

test("новое приглашение в чат ждёт общей отправки и отправки в этот же чат", () => {
  assert.equal(invitesInProgress([], "c1"), false);
  assert.equal(invitesInProgress([{ payload: { user_id: "u" } }], "c1"), true);
  assert.equal(invitesInProgress([{ payload: { chat_ids: ["c1"] } }], "c1"), true);
  assert.equal(invitesInProgress([{ payload: { chat_ids: ["c2"] } }], "c1"), false);
});
