import { test } from "node:test";
import assert from "node:assert/strict";
import {
  contactDateText,
  guestItemsText,
  guestLovesText,
  lastContactText,
  parseGuestRowExtras,
  parseGuestStatusCounts,
  parseGuestTabsData,
  visitsYearText,
} from "./win-back.ts";
import { GUEST_TABS, GUEST_TAB_LABELS, guestIntervalShort, guestTab, guestTabQuery, isGuestStatusTab } from "./status.ts";

const row = {
  id: "11111111-1111-4111-8111-111111111111",
  visitsTotal: 21,
  visits12m: 14,
  intervalDays: 9.5,
  avgCheck12m: 2620.5,
  brief: { items: ["Классика", "Молочный улун", "Лимонад", "Лишнее"], loves: ["Кальяны"] },
  quiet: true,
  lastContact: { at: "2026-11-12T10:00:00Z", date: "2026-11-12", channel: "call", outcome: " обещал прийти " },
  dnd: false,
};

test("parseGuestRowExtras: поля строки списка (507)", () => {
  const r = parseGuestRowExtras(row);
  assert.equal(r.visitsTotal, 21);
  assert.equal(r.visits12m, 14);
  assert.equal(r.intervalDays, 9.5);
  assert.equal(r.avgCheck12m, 2620.5);
  // Выжимка — тремя позициями (`mapBrief`, как в «Резервах»).
  assert.deepEqual(r.brief, { items: ["Классика", "Молочный улун", "Лимонад"], loves: ["Кальяны"] });
  assert.equal(r.quiet, true);
  assert.deepEqual(r.lastContact, { at: "2026-11-12T10:00:00Z", date: "2026-11-12", channel: "call", outcome: "обещал прийти" });
  assert.equal(r.dnd, false);
});

test("parseGuestRowExtras: без права на подробности и без визитов", () => {
  const r = parseGuestRowExtras({ visitsTotal: 0, visits12m: 0, intervalDays: null, avgCheck12m: null, brief: null, quiet: false, lastContact: null, dnd: null });
  assert.deepEqual(r, {
    visitsTotal: 0,
    visits12m: 0,
    intervalDays: null,
    avgCheck12m: null,
    brief: null,
    quiet: false,
    lastContact: null,
    dnd: null,
  });
});

test("parseGuestRowExtras: кривые значения — как «нет», кривой контакт отбрасывается", () => {
  for (const raw of [null, "x", [], {}]) {
    const r = parseGuestRowExtras(raw);
    assert.equal(r.visitsTotal, 0);
    assert.equal(r.visits12m, 0);
    assert.equal(r.quiet, false);
    assert.equal(r.dnd, null);
    assert.equal(r.lastContact, null);
  }
  assert.equal(parseGuestRowExtras({ ...row, visitsTotal: -3, visits12m: "7" }).visitsTotal, 0);
  assert.equal(parseGuestRowExtras({ ...row, visits12m: "7" }).visits12m, 7);
  assert.equal(parseGuestRowExtras({ ...row, quiet: "true" }).quiet, false);
  assert.equal(parseGuestRowExtras({ ...row, lastContact: { at: "вчера", date: "2026-11-12", channel: "call" } }).lastContact, null);
  assert.equal(parseGuestRowExtras({ ...row, lastContact: { at: row.lastContact.at, channel: "call" } }).lastContact, null);
  assert.equal(parseGuestRowExtras({ ...row, lastContact: { ...row.lastContact, channel: "sms" } }).lastContact, null);
});

test("parseGuestStatusCounts: все вкладки, нет значения — 0", () => {
  const c = parseGuestStatusCounts({ all: 10, none: "3", cooling: 2, lost: -1, extra: 5 });
  assert.deepEqual(Object.keys(c), [...GUEST_TABS]);
  assert.equal(c.all, 10);
  assert.equal(c.none, 3);
  assert.equal(c.cooling, 2);
  assert.equal(c.lost, 0);
  assert.equal(c.new, 0);
  assert.deepEqual(Object.values(parseGuestStatusCounts(null)), GUEST_TABS.map(() => 0));
});

test("вкладки: порядок, подписи, адрес и фильтр списка", () => {
  assert.deepEqual(
    GUEST_TABS.map((t) => GUEST_TAB_LABELS[t]),
    ["Все", "Новые", "Активные", "Вернулись", "Ходят реже", "Остывают", "Не вернулись", "Пропали", "Разовые", "Без визитов"],
  );
  assert.equal(guestTab("cooling"), "cooling");
  assert.equal(guestTab("none"), "none");
  assert.equal(guestTab("Остывают"), "all");
  assert.equal(guestTab(undefined), "all");
  assert.equal(guestTab(["cooling"]), "all");
  assert.deepEqual(guestTabQuery("all"), { status: [], sort: "name" });
  assert.deepEqual(guestTabQuery("none"), { status: ["none"], sort: "attention" });
  assert.deepEqual(guestTabQuery("lost"), { status: ["lost"], sort: "attention" });
  assert.equal(isGuestStatusTab("all"), false);
  assert.equal(isGuestStatusTab("none"), false);
  assert.equal(isGuestStatusTab("one_time"), true);
});

test("выжимка: «Любит» и 2–3 позиции", () => {
  const brief = { items: ["Классика", "Улун"], loves: ["Кальяны", "Чай"] };
  assert.equal(guestLovesText(brief), "Любит: Кальяны, Чай");
  assert.equal(guestItemsText(brief), "Обычно: Классика, Улун");
  assert.equal(guestLovesText({ ...brief, loves: [] }), null);
  assert.equal(guestItemsText({ ...brief, items: [] }), null);
  assert.equal(guestLovesText(null), null);
});

test("контакт: рабочая дата, канал и итог", () => {
  // Дату считает база (рабочая дата заведения): здесь только вид.
  assert.equal(contactDateText("2026-11-12", "2026-12-07"), "12\u00a0ноя");
  assert.equal(contactDateText("2025-11-11", "2026-12-07"), "11\u00a0ноя\u00a02025");
  const c = { at: "2026-11-12T22:30:00Z", date: "2026-11-12", channel: "call" as const, outcome: "обещал прийти" };
  assert.equal(lastContactText(c, "2026-12-07"), "Связывались 12\u00a0ноя: звонок, обещал прийти");
  assert.equal(lastContactText({ ...c, channel: "telegram", outcome: null }, "2026-12-07"), "Связывались 12\u00a0ноя: Telegram");
});

test("визиты за год под общим числом", () => {
  assert.equal(visitsYearText(14), "за год 14");
  assert.equal(visitsYearText(1200), "за год 1 200");
});

test("«Обычно»: раз в N дней", () => {
  assert.equal(guestIntervalShort(9.4), "Раз в 9 дней");
  assert.equal(guestIntervalShort(22), "Раз в 22 дня");
  assert.equal(guestIntervalShort(1.2), "Каждый день");
  assert.equal(guestIntervalShort(0.3), null);
  assert.equal(guestIntervalShort(null), null);
});

test("parseGuestTabsData: пороги из ответа, нет — null, мусор — по умолчанию", () => {
  const d = parseGuestTabsData({ all: 5, rules: { newDays: 20, lostMinDays: 5000 } });
  assert.equal(d.counts.all, 5);
  assert.equal(d.rules?.newDays, 20);
  assert.equal(d.rules?.lostMinDays, 90);
  assert.equal(parseGuestTabsData({ all: 5 }).rules, null);
  assert.equal(parseGuestTabsData(null).rules, null);
});
