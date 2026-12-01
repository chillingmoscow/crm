import assert from "node:assert/strict";
import { test } from "node:test";

import { comparisonText, dayMetrics, metricsSummary, tipsShareText, type StationMetricsRaw } from "./home-metrics.ts";

const day = (status: "preliminary" | "complete" | "imported", turnover: number, extra = {}, overrides = {}) => ({
  status,
  calculated: { turnover, checks: 100, tips: 5000, deposits: 10000, ...extra },
  overrides,
});

test("оба дня закрыты: сравнение с прошлой неделей", () => {
  const raw: StationMetricsRaw = {
    businessDate: "2026-11-27",
    today: day("complete", 120_000),
    lastWeek: day("complete", 100_000),
  };
  const m = dayMetrics(raw);
  assert.equal(m.empty, false);
  assert.equal(m.turnover, 120_000);
  assert.equal(m.checks, 100);
  assert.equal(m.tips, 5000);
  assert.equal(m.deposits, 10000);
  assert.ok(m.vsLastWeek !== null && Math.abs(m.vsLastWeek - 0.2) < 1e-9);
});

test("сегодня предварительно — без сравнения", () => {
  const m = dayMetrics({
    businessDate: "2026-11-27",
    today: day("preliminary", 120_000),
    lastWeek: day("complete", 100_000),
  });
  assert.equal(m.vsLastWeek, null);
  assert.equal(m.turnover, 120_000);
});

test("прошлый день не закрыт или без оборота — без сравнения", () => {
  assert.equal(
    dayMetrics({ businessDate: "2026-11-27", today: day("complete", 1), lastWeek: day("imported", 1) }).vsLastWeek,
    null,
  );
  assert.equal(
    dayMetrics({ businessDate: "2026-11-27", today: day("complete", 1), lastWeek: day("complete", 0) }).vsLastWeek,
    null,
  );
  assert.equal(dayMetrics({ businessDate: "2026-11-27", today: day("complete", 1), lastWeek: null }).vsLastWeek, null);
});

test("сегодня нет данных — пусто", () => {
  const m = dayMetrics({ businessDate: "2026-11-27", today: null, lastWeek: day("complete", 100_000) });
  assert.equal(m.empty, true);
  assert.equal(m.turnover, null);
  assert.equal(m.vsLastWeek, null);
});

test("правка оборота перекрывает расчёт", () => {
  const m = dayMetrics({
    businessDate: "2026-11-27",
    today: day("complete", 120_000, {}, { turnover: 150_000 }),
    lastWeek: day("complete", 100_000),
  });
  assert.equal(m.turnover, 150_000);
  assert.ok(m.vsLastWeek !== null && Math.abs(m.vsLastWeek - 0.5) < 1e-9);
});

test("подпись сравнения: день недели в нужном падеже, типографский минус", () => {
  assert.equal(comparisonText(0.2, "2026-11-27"), "+20% к прошлой пятнице");
  assert.equal(comparisonText(-0.12, "2026-11-30"), "−12% к прошлому понедельнику");
  assert.equal(comparisonText(0.05, "2026-12-01"), "+5% к прошлому вторнику");
  assert.equal(comparisonText(0.05, "2026-12-02"), "+5% к прошлой среде");
  assert.equal(comparisonText(0.05, "2026-12-03"), "+5% к прошлому четвергу");
  assert.equal(comparisonText(0.05, "2026-11-28"), "+5% к прошлой субботе");
  assert.equal(comparisonText(0.05, "2026-11-29"), "+5% к прошлому воскресенью");
  assert.equal(comparisonText(0, "2026-11-29"), "0% к прошлому воскресенью");
});

test("ответ блока: подпись сравнения, пустой ответ — пусто", () => {
  assert.deepEqual(
    metricsSummary({ businessDate: "2026-11-27", today: day("complete", 120_000), lastWeek: day("complete", 100_000) })
      .comparison,
    "+20% к прошлой пятнице",
  );
  const empty = metricsSummary(null);
  assert.equal(empty.metrics.empty, true);
  assert.equal(empty.comparison, null);
});

test("чаевые — доля от оборота с одной цифрой после запятой", () => {
  assert.equal(tipsShareText(1850, 88225), "2,1% от оборота");
  assert.equal(tipsShareText(0, 1000), "0% от оборота");
  assert.equal(tipsShareText(500, 1000), "50% от оборота");
  assert.equal(tipsShareText(100, 0), null);
  assert.equal(tipsShareText(null, 1000), null);
  assert.equal(tipsShareText(100, null), null);
});
