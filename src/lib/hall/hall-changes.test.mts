import { test } from "node:test";
import assert from "node:assert/strict";
import { changesHallRange, refreshesHallDay, type HallChange } from "./hall-changes.ts";

test("hall changes: cashier events refresh the day but not the week/month range", () => {
  const cashier: HallChange[] = [
    { kind: "pulse", section: "orders" },
    { kind: "realtime", table: "venue_table_orders" },
  ];
  for (const c of cashier) {
    assert.equal(refreshesHallDay(c), true, JSON.stringify(c));
    assert.equal(changesHallRange(c), false, JSON.stringify(c));
  }
});

test("hall changes: reservation events, own commands and resyncs refresh both", () => {
  const both: HallChange[] = [
    { kind: "pulse", section: "reservations" },
    { kind: "pulse", section: null },
    { kind: "realtime", table: "reservations" },
    { kind: "command" },
    { kind: "resync" },
  ];
  for (const c of both) {
    assert.equal(refreshesHallDay(c), true, JSON.stringify(c));
    assert.equal(changesHallRange(c), true, JSON.stringify(c));
  }
});

test("hall changes: other sections touch neither", () => {
  for (const section of ["tasks", "marks", "sales"] as const) {
    assert.equal(refreshesHallDay({ kind: "pulse", section }), false);
    assert.equal(changesHallRange({ kind: "pulse", section }), false);
  }
});
