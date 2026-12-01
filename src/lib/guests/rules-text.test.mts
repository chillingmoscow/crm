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
