import { test } from "node:test";
import assert from "node:assert/strict";
import { closedWithOpenCheck } from "./cash-return.ts";

const order = (tableId: string, reservationId: string | null) => ({ tableId, reservationId });
const res = (id: string, state: "seated" | "finished") => ({ id, state });

test("the company whose table was closed while its check is still open", () => {
  assert.deepEqual(closedWithOpenCheck([order("t1", "a")], [res("a", "finished")], "t1"), [res("a", "finished")]);
});

test("nobody to bring back: no record, still sitting, another table, unknown record", () => {
  const rs = [res("a", "seated"), res("b", "finished")];
  assert.deepEqual(closedWithOpenCheck([order("t1", null)], rs, "t1"), []);
  assert.deepEqual(closedWithOpenCheck([order("t1", "a")], rs, "t1"), []);
  assert.deepEqual(closedWithOpenCheck([order("t2", "b")], rs, "t1"), []);
  assert.deepEqual(closedWithOpenCheck([order("t1", "gone")], rs, "t1"), []);
});

test("two checks of one company give it once; two companies are both listed", () => {
  const rs = [res("a", "finished"), res("b", "finished")];
  assert.deepEqual(
    closedWithOpenCheck([order("t1", "a"), order("t1", "a"), order("t1", "b")], rs, "t1").map((r) => r.id),
    ["a", "b"],
  );
});
