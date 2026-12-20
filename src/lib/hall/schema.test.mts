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

test("мероприятие: больше 8 столов, до 500 гостей", () => {
  const ids = Array.from({ length: 9 }, (_, i) => `11111111-1111-4111-8111-11111111111${i}`);
  const create = {
    startsAt: "2026-12-08T18:00:00Z", durationMin: 180, partySize: 500, tableIds: ids, channel: "call", guest: { name: "Банкет" },
  };
  assert.equal(reservationInputSchema.create.safeParse(create).success, true);
  const over = reservationInputSchema.create.safeParse({ ...create, partySize: 501 });
  assert.equal(over.success, false);
  assert.equal(!over.success && over.error.issues[0].message, "Проверьте число гостей");
});

test("«Условия» мероприятия: суммы и комментарий, без лишних ключей", () => {
  const terms = reservationInputSchema.terms;
  assert.equal(terms.safeParse({ prepayment: 10000, note: null }).success, true);
  assert.equal(terms.safeParse({ deposit: 30000, prepayment: null, note: "Банкет" }).success, true);
  const neg = terms.safeParse({ prepayment: -1 });
  assert.equal(neg.success, false);
  assert.equal(!neg.success && neg.error.issues[0].message, "Проверьте сумму");
  assert.equal(terms.safeParse({ prepayment: 100_000_001 }).success, false);
  assert.equal(terms.safeParse({ prepayment: 1.005 }).success, false);
  assert.equal(terms.safeParse({ prepayment: 1234.56 }).success, true);
  assert.equal(terms.safeParse({ prepayment: 1, extra: 1 }).success, false);
  assert.equal(terms.safeParse({ note: "я".repeat(501) }).success, false);
});

test("hookah details: old client shape (no mix / null mix) still accepted — deploy skew", () => {
  assert.equal(reservationInputSchema.details.safeParse({ hookah: { prepare: true } }).success, true);
  assert.equal(reservationInputSchema.details.safeParse({ hookah: { prepare: true, mix: null } }).success, true);
  assert.equal(reservationInputSchema.details.safeParse({ hookah: { prepare: true, mix: "как всегда" } }).success, true);
});
