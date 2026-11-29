import { test } from "node:test";
import assert from "node:assert/strict";
import { commitOnEnter, highlightFor, moveHighlight, typedInvalid } from "./combobox-match.ts";
import { parseClock, parseDuration } from "../hall/time.ts";

const times = [{ value: 1320, label: "22:00" }, { value: 1350, label: "22:30" }, { value: 1380, label: "23:00" }, { value: 1410, label: "23:30" }];
const durations = [{ value: 120, label: "2 ч" }, { value: 150, label: "2 ч 30 мин" }, { value: 180, label: "3 ч" }];

test("highlight follows typed digits, else the current value", () => {
  assert.equal(highlightFor(times, "23", null), 2);
  assert.equal(highlightFor(times, "2230", 1380), 1);
  assert.equal(highlightFor(times, "", 1410), 3);
  assert.equal(highlightFor(times, "19", 1350), 1);
  assert.equal(highlightFor(times, "", null), -1);
});

test("arrow keys clamp to the list", () => {
  assert.equal(moveHighlight(-1, 1, 4), 0);
  assert.equal(moveHighlight(-1, -1, 4), 3);
  assert.equal(moveHighlight(3, 1, 4), 3);
  assert.equal(moveHighlight(0, -1, 4), 0);
  assert.equal(moveHighlight(0, 1, 0), -1);
});

test("Enter takes the typed value, else the highlighted option", () => {
  assert.equal(commitOnEnter(times, "2310", true, 2, parseClock), 1390);
  assert.equal(commitOnEnter(durations, "2,5", true, 0, parseDuration), 150);
  // «23» не время — берём подсвеченный «23:00».
  assert.equal(commitOnEnter(times, "23", true, 2, parseClock), 1380);
  // После стрелок набранный текст не важен.
  assert.equal(commitOnEnter(durations, "2", false, 2, parseDuration), 180);
  assert.equal(commitOnEnter(times, "abc", true, -1, parseClock), null);
});

test("red frame only for a typed value that cannot be read", () => {
  assert.equal(typedInvalid("2399", true, parseClock), true);
  assert.equal(typedInvalid("23", true, parseClock), false);
  assert.equal(typedInvalid("2399", false, parseClock), false);
  assert.equal(typedInvalid("2,5", true, parseDuration), false);
});
