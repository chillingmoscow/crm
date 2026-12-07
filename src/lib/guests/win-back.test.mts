import { test } from "node:test";
import assert from "node:assert/strict";
import {
  contactDateText,
  lastContactText,
  parseWinBack,
  todayIn,
  winBackItemsText,
  winBackLovesText,
  winBackTab,
} from "./win-back.ts";

const row = {
  id: "11111111-1111-4111-8111-111111111111",
  name: " Анна ",
  photoPath: null,
  phone: "+79851239876",
  status: "cooling",
  statusSince: "2026-11-20",
  intervalDays: 9.5,
  lastVisit: "2026-11-02",
  visits12m: 14,
  avgCheck12m: 2620.5,
  brief: { items: ["Классика", "Молочный улун", "Лимонад", "Лишнее"], loves: ["Кальяны"], table: "5" },
  lastContact: { at: "2026-11-12T10:00:00Z", channel: "call", outcome: "обещал прийти" },
};

test("parseWinBack: строки, числа вкладок и вкладка", () => {
  const r = parseWinBack({
    tab: "slowing",
    total: "3",
    counts: { cooling: 2, not_returned: 0, slowing: 3 },
    rows: [row, { ...row, id: null }, { ...row, id: "x", status: "active-ish" }],
  });
  assert.equal(r.tab, "slowing");
  assert.equal(r.total, 3);
  assert.deepEqual(r.counts, { cooling: 2, not_returned: 0, slowing: 3, lost: 0 });
  assert.equal(r.rows.length, 1);
  const g = r.rows[0];
  assert.equal(g.name, "Анна");
  assert.equal(g.phone, "+79851239876");
  assert.equal(g.status, "cooling");
  assert.equal(g.statusSince, "2026-11-20");
  assert.deepEqual(g.brief?.items, ["Классика", "Молочный улун", "Лимонад"]);
  assert.deepEqual(g.lastContact, { at: "2026-11-12T10:00:00Z", channel: "call", outcome: "обещал прийти" });
});

test("parseWinBack: пустой и кривой ответ — пустой список «Остывают»", () => {
  for (const raw of [null, "x", [], { rows: "x", counts: [] }]) {
    const r = parseWinBack(raw);
    assert.equal(r.tab, "cooling");
    assert.equal(r.total, 0);
    assert.deepEqual(r.rows, []);
    assert.deepEqual(r.counts, { cooling: 0, not_returned: 0, slowing: 0, lost: 0 });
  }
});

test("parseWinBack: без телефона, контакта и выжимки — null; кривой контакт отбрасывается", () => {
  const r = parseWinBack({
    tab: "lost",
    rows: [
      { ...row, phone: "+7", brief: null, lastContact: null, visits12m: null },
      { ...row, id: "22222222-2222-4222-8222-222222222222", lastContact: { at: "вчера", channel: "call" } },
      { ...row, id: "33333333-3333-4333-8333-333333333333", lastContact: { at: row.lastContact.at, channel: "sms" } },
    ],
  });
  assert.equal(r.rows[0].phone, null);
  assert.equal(r.rows[0].brief, null);
  assert.equal(r.rows[0].lastContact, null);
  assert.equal(r.rows[0].visits12m, null);
  assert.equal(r.rows[1].lastContact, null);
  assert.equal(r.rows[2].lastContact, null);
});

test("winBackTab: незнакомое значение — «Остывают»", () => {
  assert.equal(winBackTab("lost"), "lost");
  assert.equal(winBackTab("active"), "cooling");
  assert.equal(winBackTab(undefined), "cooling");
});

test("выжимка: «Любит» и 2–3 позиции", () => {
  const brief = { items: ["Классика", "Улун"], loves: ["Кальяны", "Чай"], table: null };
  assert.equal(winBackLovesText(brief), "Любит: Кальяны, Чай");
  assert.equal(winBackItemsText(brief), "Обычно: Классика, Улун");
  assert.equal(winBackLovesText({ ...brief, loves: [] }), null);
  assert.equal(winBackItemsText({ ...brief, items: [] }), null);
  assert.equal(winBackLovesText(null), null);
});

test("контакт: дата в поясе заведения, канал и итог", () => {
  // 22:30 UTC 11 ноября — уже 12 ноября в Москве.
  assert.equal(contactDateText("2026-11-11T22:30:00Z", "Europe/Moscow", "2026-12-07"), "12.11");
  assert.equal(contactDateText("2025-11-11T10:00:00Z", "Europe/Moscow", "2026-12-07"), "11.11.2025");
  assert.equal(
    lastContactText({ at: "2026-11-12T10:00:00Z", channel: "call", outcome: "обещал прийти" }, "Europe/Moscow", "2026-12-07"),
    "Связывались 12.11: звонок, обещал прийти",
  );
  assert.equal(
    lastContactText({ at: "2026-11-12T10:00:00Z", channel: "telegram", outcome: null }, "Europe/Moscow", "2026-12-07"),
    "Связывались 12.11: Telegram",
  );
  // Незнакомый пояс — не падает.
  assert.equal(contactDateText("2026-11-12T10:00:00Z", "Нет/Пояса", "2026-12-07"), "12.11");
});

test("todayIn: календарная дата в поясе", () => {
  assert.equal(todayIn("Europe/Moscow", new Date("2026-12-06T22:00:00Z")), "2026-12-07");
  assert.equal(todayIn("UTC", new Date("2026-12-06T22:00:00Z")), "2026-12-06");
});
