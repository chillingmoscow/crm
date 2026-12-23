import test from "node:test";
import assert from "node:assert/strict";

import { listStatuses } from "./list-statuses.ts";

const ACTIVE = ["new", "review", "interview", "trial"];

test("listStatuses: without a choice the list holds only candidates in progress", () => {
  assert.deepEqual(listStatuses(undefined, undefined), ACTIVE);
  assert.deepEqual(listStatuses([], ""), ACTIVE);
  assert.deepEqual(listStatuses("", "   "), ACTIVE);
});

test("listStatuses: an explicit choice wins, with or without a search", () => {
  assert.deepEqual(listStatuses(["rejected"], ""), ["rejected"]);
  assert.deepEqual(listStatuses("trial", "Анна"), ["trial"]);
});

test("listStatuses: a search without a choice also looks through rejected ones", () => {
  assert.equal(listStatuses([], "Анна"), null);
});
