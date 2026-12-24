import assert from "node:assert/strict";
import test from "node:test";
import { inviteQueue, isInviteQueued, sentByBot } from "./chat-invites-state.ts";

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
  const queued = (...payloads: object[]) => isInviteQueued(inviteQueue(payloads.map((payload) => ({ payload }))), "c1");
  assert.equal(queued(), false);
  assert.equal(queued({ user_id: "u" }), true);
  assert.equal(queued({ chat_ids: ["c1"] }), true);
  assert.equal(queued({ chat_ids: ["c2"] }), false);
  assert.equal(queued({ chat_ids: ["c2"] }, { user_id: "u" }), true);
});
