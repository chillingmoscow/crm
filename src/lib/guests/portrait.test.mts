import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseGuestPortrait,
  portraitHidesNotion,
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
  dayStart: 14,
  metrics: { visitsTotal: 12, firstVisit: "2024-05-02" },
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
  assert.equal(p.dayStart, 14);
  assert.deepEqual(p.metrics, { visitsTotal: 12, firstVisit: "2024-05-02" });
});

test("parseGuestPortrait: без права на подробности и без метрик", () => {
  const rest: Record<string, unknown> = { ...full };
  delete rest.avgCheck12m;
  const p = parseGuestPortrait({ ...rest, lastVisits: [{ date: "2026-11-28", tables: [], items: [] }], metrics: null });
  assert.equal(p.avgCheck12m, null);
  assert.equal(p.lastVisits[0].total, null);
  assert.equal(p.metrics, null);
});

test("parseGuestPortrait: пустой и чужой ответ — пустой портрет", () => {
  for (const raw of [null, undefined, "x", [], {}]) {
    const p = parseGuestPortrait(raw);
    assert.equal(p.came, 0);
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
  assert.equal(portraitHidesNotion(null), false);
  assert.equal(portraitHidesNotion({ tables: [], arrivals: [] }), false);
  assert.equal(portraitHidesNotion({ tables: p.tables, arrivals: [] }), true);
  assert.equal(portraitHidesNotion({ tables: [], arrivals: p.arrivals }), true);
});
