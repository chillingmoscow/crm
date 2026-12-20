import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultGuestStatusRules } from "./status.ts";
import {
  lastVisitTitle,
  parseGuestPortrait,
  portraitCheckTrend,
  portraitHiddenNotionKeys,
  portraitVisitTrend,
  portraitItemText,
  portraitShareText,
  portraitTableText,
  portraitUsualTime,
  portraitVisitItemsText,
} from "./portrait.ts";

const full = {
  visits12m: 6,
  avgCheck12m: 2620.5,
  items: [
    { name: "Кальян / Классика", visits: 5, share: 83 },
    { name: "  ", visits: 1, share: 10 },
    { visits: 2, share: 20 },
    "мусор",
  ],
  loves: [{ name: "Кальян", share: 83 }, { share: 50 }],
  arrivals: [[5, 420], [6, 450], [6, 480], [9], "x", [1, "y"]],
  tables: [
    { name: "P1", title: "Камин", hall: "Веранда", visits: 3 },
    { name: "Окно", title: null, hall: null, visits: 1 },
    { title: "без кода" },
  ],
  lastVisits: [
    {
      date: "2026-11-28",
      tables: ["P1", "", 5],
      total: 6600,
      items: [{ name: "Кальян / Классика", quantity: 2 }, { name: "Улун", quantity: null }, { quantity: 1 }],
    },
    { date: "28.11.2026", tables: [], items: [] },
    { date: "2026-11-20", tables: [], items: [] },
  ],
  firstVisit: "2025-03-01",
  came: 9,
  visitDays: 11,
  checks12m: 4,
  dayStart: 14,
  metrics: {
    visitsTotal: 12,
    firstVisit: "2024-05-02",
    visits12m: 8,
    visits90d: 2,
    visitsPrev90d: 5,
    avgCheck12m: 2000,
    avgCheck90d: "2500.00",
    trendDays: 60,
    trendRatio: 0.4,
    trendMin: 3,
  },
};

test("parseGuestPortrait: полный ответ, кривые элементы пропускаются", () => {
  const p = parseGuestPortrait(full);
  assert.equal(p.visits12m, 6);
  assert.equal(p.avgCheck12m, 2620.5);
  assert.deepEqual(p.items, [{ name: "Кальян / Классика", visits: 5, share: 83 }]);
  assert.deepEqual(p.loves, [{ name: "Кальян", share: 83 }]);
  assert.deepEqual(p.arrivals, [[5, 420], [6, 450], [6, 480]]);
  assert.deepEqual(p.tables, [
    { name: "P1", title: "Камин", hall: "Веранда", visits: 3 },
    { name: "Окно", title: null, hall: null, visits: 1 },
  ]);
  assert.equal(p.lastVisits.length, 2);
  assert.deepEqual(p.lastVisits[0], {
    date: "2026-11-28",
    kind: null,
    tables: ["P1"],
    total: 6600,
    items: [
      { name: "Кальян / Классика", quantity: 2 },
      { name: "Улун", quantity: null },
    ],
  });
  assert.equal(p.lastVisits[1].total, null);
  assert.equal(p.firstVisit, "2025-03-01");
  assert.equal(p.came, 9);
  assert.equal(p.visitDays, 11);
  assert.equal(p.checks12m, 4);
  assert.equal(p.dayStart, 14);
  assert.deepEqual(p.metrics, {
    visitsTotal: 12,
    firstVisit: "2024-05-02",
    visits12m: 8,
    visits90d: 2,
    visitsPrev90d: 5,
    avgCheck12m: 2000,
    avgCheck90d: 2500,
    trendDays: 60,
    trendRatio: 0.4,
    trendMin: 3,
    rules: defaultGuestStatusRules,
  });
});

test("parseGuestPortrait: без права на подробности и без метрик", () => {
  const rest: Record<string, unknown> = { ...full };
  delete rest.avgCheck12m;
  const p = parseGuestPortrait({ ...rest, lastVisits: [{ date: "2026-11-28", tables: [], items: [] }], metrics: null });
  assert.equal(p.avgCheck12m, null);
  assert.equal(p.lastVisits[0].total, null);
  assert.equal(p.metrics, null);
  // Метрики без средних чеков и порогов (старая база) — пороги по умолчанию.
  const q = parseGuestPortrait({ metrics: { visitsTotal: 3, firstVisit: null, visits90d: 1, visitsPrev90d: 4, trendRatio: 7 } });
  assert.deepEqual(q.metrics, {
    visitsTotal: 3,
    firstVisit: null,
    visits12m: null,
    visits90d: 1,
    visitsPrev90d: 4,
    avgCheck12m: null,
    avgCheck90d: null,
    trendDays: 90,
    trendRatio: 0.5,
    trendMin: 4,
    rules: defaultGuestStatusRules,
  });
  // Пороги заведения (493): неполные и кривые — по умолчанию; kind визита — только известный.
  const r = parseGuestPortrait({
    metrics: { visitsTotal: 1, rules: { newDays: 20, lostFactor: 99, coolingMinDays: "x" } },
    lastVisits: [
      { date: "2026-11-28", kind: "accrual" },
      { date: "2026-11-20", kind: "bogus" },
    ],
  });
  assert.deepEqual(r.metrics?.rules, { ...defaultGuestStatusRules, newDays: 20 });
  assert.deepEqual(
    r.lastVisits.map((v) => v.kind),
    ["accrual", null],
  );
});

test("parseGuestPortrait: пустой и чужой ответ — пустой портрет", () => {
  for (const raw of [null, undefined, "x", [], {}]) {
    const p = parseGuestPortrait(raw);
    assert.equal(p.came, 0);
    assert.equal(p.checks12m, 0);
    assert.equal(p.visits12m, 0);
    assert.deepEqual(p.items, []);
    assert.deepEqual(p.lastVisits, []);
    assert.equal(p.firstVisit, null);
    assert.equal(p.dayStart, 0);
    assert.equal(p.metrics, null);
  }
  // Начало дня вне суток — 0; метрики без числа визитов — нет метрик.
  assert.equal(parseGuestPortrait({ dayStart: 30 }).dayStart, 0);
  assert.equal(parseGuestPortrait({ metrics: { firstVisit: "2024-01-01" } }).metrics, null);
  // Числа строкой (numeric из базы) читаются.
  assert.equal(parseGuestPortrait({ avgCheck12m: "1000.00" }).avgCheck12m, 1000);
});

test("тексты портрета", () => {
  assert.equal(portraitShareText(83), "в 83% визитов");
  assert.equal(portraitItemText({ name: "Кальян / Классика", quantity: 2 }), "Кальян / Классика ×2");
  assert.equal(portraitItemText({ name: "Улун", quantity: 1 }), "Улун");
  assert.equal(portraitItemText({ name: "Улун", quantity: null }), "Улун");
  assert.equal(portraitItemText({ name: "Сыр", quantity: 0.5 }), "Сыр ×0,5");
  assert.equal(
    portraitVisitItemsText([
      { name: "Кальян / Классика", quantity: 2 },
      { name: "Молочный улун", quantity: 3 },
    ]),
    "Кальян / Классика ×2 · Молочный улун ×3",
  );
  assert.equal(portraitTableText({ name: "5", title: "Камин" }), "5 · Камин");
  assert.equal(portraitTableText({ name: "Камин", title: "камин" }), "Камин");
  assert.equal(portraitTableText({ name: "5", title: null }), "5");
});

test("portraitUsualTime и скрытие строк Notion (R3)", () => {
  const p = parseGuestPortrait(full);
  // Начало дня 14:00: 420 мин — 21:00.
  assert.equal(portraitUsualTime(p), "обычно сб, 21:30–23:30");
  assert.equal(portraitUsualTime({ arrivals: [], dayStart: 14 }), null);
  assert.deepEqual(portraitHiddenNotionKeys(null), []);
  assert.deepEqual(portraitHiddenNotionKeys({ tables: [], arrivals: [], dayStart: 14 }), []);
  assert.deepEqual(portraitHiddenNotionKeys({ tables: p.tables, arrivals: [], dayStart: 14 }), ["Любимые зоны"]);
  assert.deepEqual(portraitHiddenNotionKeys({ tables: [], arrivals: p.arrivals, dayStart: 14 }), ["Время посещения"]);
  // Приходы есть, но привычки из них не складывается (меньше трёх) — «Время посещения» остаётся.
  assert.deepEqual(portraitHiddenNotionKeys({ tables: [], arrivals: [[5, 420]], dayStart: 14 }), []);
  assert.deepEqual(portraitHiddenNotionKeys(p), ["Любимые зоны", "Время посещения"]);
});

const metrics = (over: Record<string, unknown>) => parseGuestPortrait({ metrics: { visitsTotal: 10, ...over } }).metrics;

test("portraitVisitTrend: «реже» — правило статуса «Ходит реже», «чаще» — вдвое, от 4 и не у нового", () => {
  assert.equal(portraitVisitTrend(null), null);
  assert.equal(portraitVisitTrend(metrics({})), null);
  // По умолчанию: предыдущих от 4, последних не больше половины.
  assert.equal(portraitVisitTrend(metrics({ visits90d: 2, visitsPrev90d: 4 })), "less");
  assert.equal(portraitVisitTrend(metrics({ visits90d: 3, visitsPrev90d: 4 })), null);
  assert.equal(portraitVisitTrend(metrics({ visits90d: 1, visitsPrev90d: 3 })), null);
  assert.equal(portraitVisitTrend(metrics({ visits90d: 0, visitsPrev90d: 4 })), "less");
  // Пороги заведения.
  assert.equal(portraitVisitTrend(metrics({ visits90d: 1, visitsPrev90d: 3, trendMin: 3 })), "less");
  assert.equal(portraitVisitTrend(metrics({ visits90d: 2, visitsPrev90d: 4, trendRatio: 0.3 })), null);
  // «Чаще».
  assert.equal(portraitVisitTrend(metrics({ visits90d: 4, visitsPrev90d: 2 })), "more");
  // Новый гость: «раньше» визитов не было — сравнивать не с чем.
  assert.equal(portraitVisitTrend(metrics({ visits90d: 4, visitsPrev90d: 0 })), null);
  assert.equal(portraitVisitTrend(metrics({ visits90d: 6, visitsPrev90d: 1 })), "more");
  assert.equal(portraitVisitTrend(metrics({ visits90d: 3, visitsPrev90d: 1 })), null);
  assert.equal(portraitVisitTrend(metrics({ visits90d: 5, visitsPrev90d: 3 })), null);
});

test("portraitCheckTrend: ±20% к годовому", () => {
  assert.equal(portraitCheckTrend(null), null);
  assert.equal(portraitCheckTrend(metrics({ avgCheck12m: 1000 })), null);
  assert.equal(portraitCheckTrend(metrics({ avgCheck12m: 1000, avgCheck90d: 1200 })), "up");
  assert.equal(portraitCheckTrend(metrics({ avgCheck12m: 1000, avgCheck90d: 1199 })), null);
  assert.equal(portraitCheckTrend(metrics({ avgCheck12m: 1000, avgCheck90d: 800 })), "down");
  assert.equal(portraitCheckTrend(metrics({ avgCheck12m: 1000, avgCheck90d: 801 })), null);
  assert.equal(portraitCheckTrend(metrics({ avgCheck12m: 0, avgCheck90d: 500 })), null);
  assert.equal(portraitCheckTrend(metrics({ avgCheck12m: 2620.5, avgCheck90d: "3500.00" })), "up");
});

test("lastVisitTitle: стол, без заголовка у накоплений и Notion, стол не указан", () => {
  assert.equal(lastVisitTitle({ kind: "check", tables: ["5"] }), "Стол 5");
  assert.equal(lastVisitTitle({ kind: "reservation", tables: ["5", "6"] }), "Столы 5, 6");
  assert.equal(lastVisitTitle({ kind: "accrual", tables: [] }), null);
  assert.equal(lastVisitTitle({ kind: "notion", tables: [] }), null);
  assert.equal(lastVisitTitle({ kind: "check", tables: [] }), "Стол не указан");
  assert.equal(lastVisitTitle({ kind: null, tables: [] }), "Стол не указан");
});
