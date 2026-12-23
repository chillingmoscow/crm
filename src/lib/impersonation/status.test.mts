import assert from "node:assert/strict";
import test from "node:test";

import { impersonationStatus } from "./status.ts";

const ticket = { targetUserId: "target", targetSessionId: "s1" };

test("билета нет — просмотра нет, сессия не важна", () => {
  assert.equal(impersonationStatus(null, "target", null), "none");
});

test("билет на этого человека и эту сессию — просмотр идёт", () => {
  assert.equal(impersonationStatus(ticket, "target", { userId: "target", sessionId: "s1" }), "active");
});

test("билет остался от прежнего входа — просмотра нет", () => {
  assert.equal(impersonationStatus(ticket, "target", { userId: "target", sessionId: "s2" }), "none");
  assert.equal(impersonationStatus(ticket, "other", { userId: "other", sessionId: "s1" }), "none");
});

test("билет есть, а сессию прочитать не удалось — неизвестно, не «нет»", () => {
  assert.equal(impersonationStatus(ticket, "target", null), "unknown");
  assert.equal(impersonationStatus(ticket, "target", { userId: "target", sessionId: null }), "unknown");
  assert.equal(impersonationStatus(ticket, "target", { userId: "other", sessionId: "s1" }), "unknown");
});
