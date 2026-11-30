import { test } from "node:test";
import assert from "node:assert/strict";
import { lastVisitText } from "./last-visit.ts";

test("последний визит: день недели, дата и сколько дней назад", () => {
  assert.equal(lastVisitText("2026-11-20", "2026-11-29"), "пт, 20 ноября · 9 дней назад");
  assert.equal(lastVisitText("2026-11-27", "2026-11-29"), "пт, 27 ноября · 2 дня назад");
  assert.equal(lastVisitText("2026-11-08", "2026-11-29"), "вс, 8 ноября · 21 день назад");
});

test("последний визит: сегодня и вчера словами", () => {
  assert.equal(lastVisitText("2026-11-29", "2026-11-29"), "вс, 29 ноября · сегодня");
  assert.equal(lastVisitText("2026-11-28", "2026-11-29"), "сб, 28 ноября · вчера");
});

test("последний визит: другой год — с годом, через границу месяцев и лет", () => {
  assert.equal(lastVisitText("2025-12-31", "2026-01-02"), "ср, 31 декабря 2025 · 2 дня назад");
  assert.equal(lastVisitText("2026-02-28", "2026-03-01"), "сб, 28 февраля · вчера");
});

test("последний визит: ошибочная дата — без строки", () => {
  assert.equal(lastVisitText("", "2026-11-29"), null);
  assert.equal(lastVisitText("2026-11-20", "вчера"), null);
});
