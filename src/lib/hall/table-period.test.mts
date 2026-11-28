import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tableBounds } from "./table-period.ts";
import type { ReservationState } from "./types.ts";

type Vector = {
  name: string; state: ReservationState; start: number; dur: number;
  arrived: number | null; finished: number | null; since: number | null; from: number; to: number;
};

// Те же примеры проверяет supabase/tests/hall-reservations.sql для crm_hall_table_bounds.
const vectors = JSON.parse(readFileSync(new URL("./table-period.vectors.json", import.meta.url), "utf8")) as Vector[];

test("table period: shared vectors (same as the SQL test)", () => {
  assert.equal(vectors.length, 13);
  for (const v of vectors) {
    const got = tableBounds({ state: v.state, startMin: v.start, durationMin: v.dur, arrivedMin: v.arrived, finishedMin: v.finished }, v.since);
    assert.deepEqual(got, { from: v.from, to: v.to }, v.name);
  }
});
