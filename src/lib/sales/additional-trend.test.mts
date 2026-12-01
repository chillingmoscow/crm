import { test } from "node:test";
import assert from "node:assert/strict";
import { monthlyTrend, type AdditionalRow } from "./additional-view.ts";

const row = (date: string, bonus: number | null, tea = 2): AdditionalRow =>
  ({
    id: date,
    date,
    kind: "bar",
    metrics: { revenue: 1000, primeCost: 100, bonus, points: null, quantities: { tea } },
    rules: { bar: [], masters: [] },
  }) as unknown as AdditionalRow;

const days = (month: string, from: number, to: number, bonus: number | null, tea = 2) =>
  Array.from({ length: to - from + 1 }, (_, i) => row(`${month}-${String(from + i).padStart(2, "0")}`, bonus, tea));

test("сумма за месяц сравнивается с тем же месяцем год назад", () => {
  const rows = [...days("2025-03", 1, 31, 100), ...days("2026-03", 1, 31, 150)];
  const march = monthlyTrend(rows, "bonus", "sum").find((p) => p.month === "2026-03")!;
  assert.equal(march.value, 4650);
  assert.equal(march.yearAgo, 3100);
  assert.equal(march.yearAgoNote, null);
});

test("идущий месяц сравнивается с прошлым годом по то же число", () => {
  const rows = [...days("2025-11", 1, 30, 100), ...days("2026-11", 1, 29, 100)];
  const nov = monthlyTrend(rows, "bonus", "sum").find((p) => p.month === "2026-11")!;
  assert.equal(nov.value, 2900);
  assert.equal(nov.yearAgo, 2900);
  assert.equal(nov.yearAgoNote, "по 29-е");
});

test("год назад данных не было — сравнения нет", () => {
  const points = monthlyTrend(days("2026-03", 1, 5, 100), "bonus", "sum");
  assert.equal(points[0].yearAgo, null);
});

test("неполные данные год назад отмечены в пояснении", () => {
  const rows = [...days("2024-09", 16, 30, 100), ...days("2025-09", 1, 30, 100)];
  const sep = monthlyTrend(rows, "bonus", "sum").find((p) => p.month === "2025-09")!;
  assert.equal(sep.yearAgo, 1500);
  assert.equal(sep.yearAgoNote, "год назад — 15 дн. с данными");
});

test("среднее в день: дни без значения не считаются", () => {
  const rows = [...days("2025-01", 1, 10, 50, 4), ...days("2026-01", 1, 10, 50, 6), row("2026-01-11", null)];
  const jan = monthlyTrend(rows, "tea", "avg").find((p) => p.month === "2026-01")!;
  assert.equal(jan.yearAgo, 4);
  assert.ok(jan.value !== null && jan.value > 5);
});

test("29 февраля сравнивается с 28-м", () => {
  const rows = [...days("2027-02", 1, 28, 10), ...days("2028-02", 1, 29, 10)];
  const feb = monthlyTrend(rows, "bonus", "sum").find((p) => p.month === "2028-02")!;
  assert.equal(feb.yearAgo, 280);
  assert.equal(feb.yearAgoNote, null);
});
