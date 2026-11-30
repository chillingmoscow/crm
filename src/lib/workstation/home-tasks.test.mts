import { test } from "node:test";
import assert from "node:assert/strict";
import type { TaskOccurrence } from "../schedule/tasks.ts";
import { summarizeTasks, taskWhen } from "./home-tasks.ts";

function o(id: string, status: TaskOccurrence["status"], extra: Partial<TaskOccurrence> = {}): TaskOccurrence {
  return {
    id, venue_id: "v", definition_id: "d", business_date: "2026-11-30", shift_id: null,
    employee_id: null, user_id: null, employee_name: null,
    snapshot: { name: id } as TaskOccurrence["snapshot"], answers: {}, status, transferred: false,
    deadline_at: null, submitted_at: null, completed_at: null, review_comment: "", blocker: "",
    version: 1, adjustment_id: null, equipment: [], ...extra,
  };
}

test("готово = принятые; на проверке первыми, дальше по сроку, принятые в конце", () => {
  const out = summarizeTasks([
    o("completed", "completed", { deadline_at: "2026-11-30T10:00:00Z" }),
    o("submitted", "submitted", { deadline_at: "2026-11-30T19:00:00Z" }),
    o("assigned", "assigned", { deadline_at: "2026-11-30T17:00:00Z" }),
    o("in_progress", "in_progress", { deadline_at: "2026-11-30T15:00:00Z" }),
  ]);
  assert.equal(out.done, 1);
  assert.equal(out.total, 4);
  assert.deepEqual(out.rows.map((x) => x.id), ["submitted", "in_progress", "assigned", "completed"]);
});

test("без срока — после задач со сроком", () => {
  const out = summarizeTasks([o("none", "assigned"), o("due", "assigned", { deadline_at: "2026-11-30T15:00:00Z" })]);
  assert.deepEqual(out.rows.map((x) => x.id), ["due", "none"]);
});

test("время в строке: принято/сдано — когда, иначе — срок", () => {
  const tz = "Europe/Moscow";
  assert.equal(taskWhen(o("a", "completed", { completed_at: "2026-11-30T12:40:00Z" }), tz), "15:40");
  assert.equal(taskWhen(o("b", "submitted", { submitted_at: "2026-11-30T13:20:00Z" }), tz), "16:20");
  assert.equal(taskWhen(o("c", "assigned", { deadline_at: "2026-11-30T16:00:00Z" }), tz), "до 19:00");
  assert.equal(taskWhen(o("d", "assigned"), tz), null);
});
