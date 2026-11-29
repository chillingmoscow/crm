import { test } from "node:test";
import assert from "node:assert/strict";
import { venueTableSchema, reservationInputSchema } from "./schema.ts";

const table = {
  hallId: "11111111-1111-4111-8111-111111111111", code: "1", name: "Стол 1",
  minGuests: 2, maxGuests: 4, console: null, isVip: false, vipHourPrice: null,
};

test("table: minGuests > maxGuests rejected", () => {
  assert.equal(venueTableSchema.safeParse({ ...table, minGuests: 5 }).success, false);
  assert.equal(venueTableSchema.safeParse(table).success, true);
});

test("reservation input: unknown key rejected (strict)", () => {
  assert.equal(reservationInputSchema.extend.safeParse({ durationMin: 90, extra: 1 }).success, false);
  assert.equal(reservationInputSchema.extend.safeParse({ durationMin: 90 }).success, true);
});
