import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GUEST_STATUS_CODES,
  GUEST_STATUSES,
  GUEST_STATUS_RULE_LIMITS,
  compactGuestStatusRules,
  defaultGuestStatusRules,
  describeGuestStatusRulesChange,
  fullGuestStatusRules,
  guestIntervalText,
  guestStatus,
  guestStatusExplanation,
  guestStatusRuleConflicts,
  guestStatusSinceText,
} from "./status.ts";
import { guestRulesSchema, guestStatusRulesSchema } from "./types.ts";

test("у каждого статуса есть подпись, тон и пояснение", () => {
  assert.equal(GUEST_STATUS_CODES.length, 8);
  for (const code of GUEST_STATUS_CODES) {
    assert.ok(GUEST_STATUSES[code].label.length > 0, code);
    assert.ok(GUEST_STATUSES[code].tone, code);
    assert.ok(GUEST_STATUSES[code].hint.length > 0, code);
    assert.ok(guestStatusExplanation(code, defaultGuestStatusRules).length > 0, code);
  }
  assert.deepEqual(Object.keys(GUEST_STATUSES).sort(), [...GUEST_STATUS_CODES].sort());
});

test("тоны и подписи — как в договорённостях", () => {
  assert.deepEqual(
    Object.fromEntries(GUEST_STATUS_CODES.map((c) => [c, [GUEST_STATUSES[c].label, GUEST_STATUSES[c].tone]])),
    {
      new: ["Новый", "info"],
      not_returned: ["Не вернулся", "warning"],
      one_time: ["Разовый", "neutral"],
      active: ["Активный", "success"],
      slowing: ["Ходит реже", "warning"],
      cooling: ["Остывает", "warning"],
      lost: ["Пропал", "danger"],
      returned: ["Вернулся", "accent"],
    },
  );
});

test("guestStatus: только знакомые коды", () => {
  assert.equal(guestStatus("lost"), "lost");
  assert.equal(guestStatus("gone"), null);
  assert.equal(guestStatus(null), null);
});

test("пороги по умолчанию и в границах — как в базе", () => {
  assert.deepEqual(defaultGuestStatusRules, {
    coolingFactor: 2,
    coolingMinDays: 14,
    lostFactor: 4,
    lostMinDays: 90,
    newDays: 30,
    oneTimeDays: 180,
    trendDays: 90,
    trendRatio: 0.5,
    trendMin: 4,
    returnedDays: 30,
    contactSnoozeDays: 14,
  });
  for (const l of Object.values(GUEST_STATUS_RULE_LIMITS)) assert.ok(l.min <= l.def && l.def <= l.max);
});

test("fullGuestStatusRules: нет ключа, не число, вне границ, дробные дни — по умолчанию", () => {
  assert.deepEqual(fullGuestStatusRules(undefined), defaultGuestStatusRules);
  const r = fullGuestStatusRules({ newDays: 20, lostMinDays: 0, oneTimeDays: 10.5, trendRatio: "0.3", coolingFactor: 2.5 });
  assert.equal(r.newDays, 20);
  assert.equal(r.lostMinDays, 90);
  assert.equal(r.oneTimeDays, 180);
  assert.equal(r.trendRatio, 0.5);
  assert.equal(r.coolingFactor, 2.5);
});

test("compactGuestStatusRules: только отличия от значений по умолчанию", () => {
  assert.equal(compactGuestStatusRules(defaultGuestStatusRules), undefined);
  assert.deepEqual(compactGuestStatusRules({ ...defaultGuestStatusRules, lostMinDays: 120 }), { lostMinDays: 120 });
});

test("contactSnoozeDays (500): сохраняется вместе с порогами и читается в границах 1–90", () => {
  // Без ключа в правилах сохранение порогов молча сбросило бы срок скрытия «Кого вернуть».
  assert.deepEqual(compactGuestStatusRules(fullGuestStatusRules({ contactSnoozeDays: 30 })), { contactSnoozeDays: 30 });
  assert.equal(fullGuestStatusRules({ contactSnoozeDays: 91 }).contactSnoozeDays, 14);
  assert.equal(fullGuestStatusRules({ contactSnoozeDays: 7.5 }).contactSnoozeDays, 14);
  assert.match(describeGuestStatusRulesChange(undefined, { contactSnoozeDays: 30 }), /скрывать после контакта 30 дн\./);
});

test("describeGuestStatusRulesChange: изменённые пороги, значения по умолчанию не считаются изменением", () => {
  assert.equal(describeGuestStatusRulesChange(undefined, defaultGuestStatusRules), "");
  assert.equal(
    describeGuestStatusRulesChange(undefined, { newDays: 20, trendRatio: 0.4 }),
    "пороги статусов: «Новый» — 20 дн., «Ходит реже» — 40% визитов",
  );
});

test("«Обычно раз в N дней»: округление до дней, меньше дня — нет", () => {
  assert.equal(guestIntervalText(null), null);
  assert.equal(guestIntervalText(0.4), null);
  assert.equal(guestIntervalText(1.2), "Обычно каждый день");
  assert.equal(guestIntervalText(6.5), "Обычно раз в 7 дней");
  assert.equal(guestIntervalText(21), "Обычно раз в 21 день");
  assert.equal(guestIntervalText(3), "Обычно раз в 3 дня");
});

test("«с 12.11»: дата смены статуса, другой год — с годом", () => {
  assert.equal(guestStatusSinceText("2026-11-12", "2026-12-01"), "с 12.11");
  assert.equal(guestStatusSinceText("2025-11-12", "2026-12-01"), "с 12.11.2025");
  assert.equal(guestStatusSinceText(null), null);
});

test("несогласованные пороги — ошибка у второго поля пары, как в базе", () => {
  assert.deepEqual(guestStatusRuleConflicts(defaultGuestStatusRules), {});
  const r = { ...defaultGuestStatusRules, newDays: 180, coolingMinDays: 90, coolingFactor: 4 };
  assert.deepEqual(Object.keys(guestStatusRuleConflicts(r)).sort(), ["lostFactor", "lostMinDays", "oneTimeDays"]);
  assert.deepEqual(guestStatusRuleConflicts({ ...defaultGuestStatusRules, newDays: 179, coolingMinDays: 89, coolingFactor: 3.9 }), {});
  // Пустое поле (NaN) не сравнивается.
  assert.deepEqual(guestStatusRuleConflicts({ ...defaultGuestStatusRules, newDays: NaN }), {});
  // Схема сохранения: отсутствующий ключ — значение по умолчанию.
  assert.equal(guestStatusRulesSchema.safeParse({ newDays: 180 }).success, false);
  assert.equal(guestStatusRulesSchema.safeParse({ newDays: 60, oneTimeDays: 50 }).success, false);
  assert.equal(guestStatusRulesSchema.safeParse({ lostMinDays: 14 }).success, false);
  assert.equal(guestStatusRulesSchema.safeParse({ coolingFactor: 3, lostFactor: 2.5 }).success, false);
  assert.equal(guestStatusRulesSchema.safeParse({ coolingFactor: 1.5, lostMinDays: 730 }).success, true);
  assert.equal(guestStatusRulesSchema.safeParse({}).success, true);
  const base = {
    autoRead: false, intervalMinutes: 60, birthdayToday: false, birthdayUpcoming: false, leadDays: 14,
    groupTransitions: false, groupId: 4, birthdayHour: 13, birthdayMinute: 12, groupHour: 13, groupMinute: 15,
  };
  assert.equal(guestRulesSchema.safeParse(base).success, true);
  assert.equal(guestRulesSchema.safeParse({ ...base, statuses: { newDays: 200 } }).success, false);
});
