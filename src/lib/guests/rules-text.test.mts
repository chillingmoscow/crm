import { test } from "node:test";
import assert from "node:assert/strict";
import { describeGuestRulesChange } from "./rules-text.ts";
import { defaultGuestRules } from "./types.ts";

test("без изменений — пусто", () => {
  assert.equal(describeGuestRulesChange(defaultGuestRules, { ...defaultGuestRules }), "");
});

test("перечисляет изменённое по-русски, с заглавной", () => {
  assert.equal(
    describeGuestRulesChange(defaultGuestRules, {
      ...defaultGuestRules,
      autoRead: true,
      intervalMinutes: 20,
      groupId: 7,
      groupMinute: 5,
    }, (id) => (id === 7 ? "Gold" : "?")),
    "Обновлять автоматически: вкл.; интервал 20 мин; группа Gold; время уведомлений о новых гостях 13:05",
  );
});

test("основание укладывается в 1000 знаков при всех изменениях", () => {
  const all = describeGuestRulesChange(defaultGuestRules, {
    autoRead: true,
    intervalMinutes: 1440,
    birthdayToday: true,
    birthdayUpcoming: true,
    leadDays: 60,
    groupTransitions: true,
    groupId: 99,
    birthdayHour: 9,
    birthdayMinute: 0,
    groupHour: 23,
    groupMinute: 59,
  }, () => "x".repeat(200));
  assert.ok(all.length > 0 && all.length <= 1000);
});

test("пороги статусов: изменённые — по-русски; значения по умолчанию — не изменение", () => {
  assert.equal(
    describeGuestRulesChange(defaultGuestRules, {
      ...defaultGuestRules,
      statuses: { coolingFactor: 2, coolingMinDays: 14, lostFactor: 4, lostMinDays: 90, newDays: 30, oneTimeDays: 180, trendDays: 90, trendRatio: 0.5, trendMin: 4, returnedDays: 30 },
    }),
    "",
  );
  assert.equal(
    describeGuestRulesChange(
      { ...defaultGuestRules, statuses: { lostMinDays: 120 } },
      { ...defaultGuestRules, intervalMinutes: 30, statuses: { lostFactor: 5, newDays: 14 } },
    ),
    "Интервал 30 мин; пороги статусов: «Пропал» — 5 × перерыв, «Пропал» — не меньше 90 дн., «Новый» — 14 дн.",
  );
  assert.equal(
    describeGuestRulesChange(defaultGuestRules, { ...defaultGuestRules, statuses: { trendRatio: 0.3 } }),
    "Пороги статусов: «Ходит реже» — 30% визитов",
  );
});
