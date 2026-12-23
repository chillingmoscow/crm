import { test } from "node:test";
import assert from "node:assert/strict";
import { currentVisitNumber, visitOrdinalText } from "./visit-number.ts";
import type { GuestPortraitVisit } from "../guests/portrait.ts";

const visit = (date: string, kind: GuestPortraitVisit["kind"] = "reservation"): GuestPortraitVisit =>
  ({ date, kind, tables: [], total: null, items: [] });

test("ordinal: words up to the tenth, digits after", () => {
  assert.equal(visitOrdinalText(1), "первый визит");
  assert.equal(visitOrdinalText(7), "седьмой визит");
  assert.equal(visitOrdinalText(10), "десятый визит");
  assert.equal(visitOrdinalText(11), "11-й визит");
  assert.equal(visitOrdinalText(12), "12-й визит");
  assert.equal(visitOrdinalText(121), "121-й визит");
});

test("number: the current visit is already counted, so it is the total itself", () => {
  assert.equal(currentVisitNumber({ came: 7, visitDays: 7, lastVisits: [visit("2026-12-23"), visit("2026-12-10")] }, "2026-12-23"), 7);
  // Сегодня есть и чек, и резерв — это один день, один визит.
  assert.equal(currentVisitNumber({ came: 1, visitDays: 1, lastVisits: [visit("2026-12-23", "check")] }, "2026-12-23"), 1);
});

test("number: unknown when today is not in the count", () => {
  assert.equal(currentVisitNumber({ came: 6, visitDays: 6, lastVisits: [visit("2026-12-10")] }, "2026-12-23"), null);
  assert.equal(currentVisitNumber({ came: 0, visitDays: 0, lastVisits: [] }, "2026-12-23"), null);
  assert.equal(currentVisitNumber({ came: 6, visitDays: 6, lastVisits: [visit("2026-12-23", "notion")] }, "2026-12-23"), null);
});

test("number: unknown when the past is known only from Notion", () => {
  const today = visit("2026-12-23");
  // Одна дата Notion вместо всей прежней истории: «второй визит» завсегдатая был бы неправдой.
  assert.equal(currentVisitNumber({ came: 2, visitDays: 2, lastVisits: [today, visit("2026-05-10", "notion")] }, "2026-12-23"), null);
  assert.equal(currentVisitNumber({ came: 6, visitDays: 7, lastVisits: [today] }, "2026-12-23"), null);
});
