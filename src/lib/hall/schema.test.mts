import { test } from "node:test";
import assert from "node:assert/strict";
import { venueTableSchema, reservationInputSchema } from "./schema.ts";

const table = {
  hallId: "11111111-1111-4111-8111-111111111111", code: "1", name: "Стол 1",
  comfortGuests: 3, maxGuests: 4, seatingNote: "  ", description: null, quickrestoTableId: 7,
  console: null, isVip: false, vipHourPrice: null,
};

test("table: comfortGuests > maxGuests rejected; blank note becomes null", () => {
  assert.equal(venueTableSchema.safeParse({ ...table, comfortGuests: 5 }).success, false);
  const ok = venueTableSchema.safeParse(table);
  assert.equal(ok.success, true);
  assert.equal(ok.success && ok.data.seatingNote, null);
});

test("reservation input: unknown key rejected (strict)", () => {
  assert.equal(reservationInputSchema.extend.safeParse({ durationMin: 90, extra: 1 }).success, false);
  assert.equal(reservationInputSchema.extend.safeParse({ durationMin: 90 }).success, true);
});
