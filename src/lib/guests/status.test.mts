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
  guestTabExplanation,
  GUEST_TABS,
  guestStatusRuleConflicts,
  guestStatusSinceText,
  splitGuestTabs,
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
      lost: ["Пропал", "neutral"],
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
  // Без ключа в правилах сохранение порогов молча сбросило бы срок после контакта.
  assert.deepEqual(compactGuestStatusRules(fullGuestStatusRules({ contactSnoozeDays: 30 })), { contactSnoozeDays: 30 });
  assert.equal(fullGuestStatusRules({ contactSnoozeDays: 91 }).contactSnoozeDays, 14);
  assert.equal(fullGuestStatusRules({ contactSnoozeDays: 7.5 }).contactSnoozeDays, 14);
  assert.match(describeGuestStatusRulesChange(undefined, { contactSnoozeDays: 30 }), /после контакта — внизу вкладки 30 дн\./);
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

test("«с 12 ноя»: дата смены статуса, другой год — с годом", () => {
  assert.equal(guestStatusSinceText("2026-11-12", "2026-12-01"), "с 12\u00a0ноя");
  assert.equal(guestStatusSinceText("2025-11-12", "2026-12-01"), "с 12\u00a0ноя\u00a02025");
  assert.equal(guestStatusSinceText(null), null);
  assert.equal(guestStatusSinceText("вчера"), null);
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

test("пояснение вкладки: по умолчанию, «Все» без пояснения", () => {
  assert.equal(guestTabExplanation("all"), null);
  for (const t of GUEST_TABS.filter((x) => x !== "all")) {
    const text = guestTabExplanation(t, defaultGuestStatusRules);
    assert.ok(text && !text.includes(" · ") && !text.includes("…"), t);
  }
  assert.equal(guestTabExplanation("new"), "Был один раз, в последние 30 дней.");
  assert.equal(
    guestTabExplanation("slowing"),
    "За последние 3 месяца визитов вдвое меньше, чем за 3 месяца до этого (было хотя бы 4).",
  );
  assert.equal(guestTabExplanation("cooling"), "Не был вдвое дольше обычного для себя (не меньше 14 дней).");
  assert.equal(guestTabExplanation("not_returned"), "Был один раз, от 1 месяца до 6 месяцев назад.");
  assert.equal(guestTabExplanation("lost"), "Не был дольше четырёх своих обычных перерывов (не меньше 90 дней).");
  assert.equal(guestTabExplanation("one_time"), "Был один раз, больше полугода назад.");
});

test("пояснение вкладки: изменённые пороги попадают в текст", () => {
  const r = fullGuestStatusRules({ newDays: 20, lostMinDays: 120, lostFactor: 3, trendRatio: 0.4, coolingMinDays: 21 });
  assert.equal(guestTabExplanation("new", r), "Был один раз, в последние 20 дней.");
  assert.equal(guestTabExplanation("lost", r), "Не был дольше трёх своих обычных перерывов (не меньше 120 дней).");
  assert.match(guestTabExplanation("slowing", r)!, /не больше 40%/);
  assert.match(guestTabExplanation("cooling", r)!, /не меньше 21 дня/);
  assert.match(guestTabExplanation("not_returned", r)!, /от 20 дней до 6 месяцев/);
});

test("пояснение вкладки: склонения сроков и кратностей", () => {
  const ex = (tab: Parameters<typeof guestTabExplanation>[0], raw: Record<string, number>) =>
    guestTabExplanation(tab, fullGuestStatusRules(raw));
  // «Не вернулись»: от newDays до oneTimeDays, родительный падеж.
  assert.equal(ex("not_returned", { newDays: 1, oneTimeDays: 2 }), "Был один раз, от 1 дня до 2 дней назад.");
  assert.equal(ex("not_returned", { newDays: 5, oneTimeDays: 21 }), "Был один раз, от 5 дней до 21 дня назад.");
  assert.equal(ex("not_returned", { newDays: 30, oneTimeDays: 60 }), "Был один раз, от 1 месяца до 2 месяцев назад.");
  assert.equal(ex("not_returned", { newDays: 30, oneTimeDays: 630 }), "Был один раз, от 1 месяца до 21 месяца назад.");
  assert.equal(ex("one_time", { oneTimeDays: 150, newDays: 30 }), "Был один раз, больше 5 месяцев назад.");
  assert.equal(ex("cooling", { coolingMinDays: 21, lostMinDays: 100 }), "Не был вдвое дольше обычного для себя (не меньше 21 дня).");
  assert.equal(ex("cooling", { coolingMinDays: 2, lostMinDays: 100 }), "Не был вдвое дольше обычного для себя (не меньше 2 дней).");
  assert.equal(ex("lost", { lostMinDays: 30 }), "Не был дольше четырёх своих обычных перерывов (не меньше 30 дней).");
  // Кратность.
  assert.match(ex("cooling", { coolingFactor: 3, lostFactor: 5 })!, /дольше обычного в 3 раза /);
  assert.match(ex("cooling", { coolingFactor: 5, lostFactor: 6 })!, /дольше обычного в 5 раз /);
  assert.match(ex("cooling", { coolingFactor: 2.5, lostFactor: 6 })!, /в 2,5 раза /);
  // «Ходят реже»: один месяц и доля не вдвое.
  assert.equal(
    ex("slowing", { trendDays: 30, trendRatio: 0.5, trendMin: 4 }),
    "За последний месяц визитов вдвое меньше, чем за месяц до этого (было хотя бы 4).",
  );
  assert.equal(
    ex("slowing", { trendDays: 60, trendRatio: 0.4, trendMin: 3 }),
    "За последние 2 месяца визитов не больше 40% от числа визитов за 2 месяца до этого (было хотя бы 3).",
  );
  assert.equal(ex("new", { newDays: 1, oneTimeDays: 5 }), "Был один раз, в последний день.");
});

test("ряд вкладок: пустые — под «Ещё», «Все» и открытые остаются в ряду", () => {
  const counts = { ...(Object.fromEntries(GUEST_TABS.map((t) => [t, 0])) as Record<(typeof GUEST_TABS)[number], number>) };
  counts.all = 40;
  counts.new = 3;
  assert.deepEqual(splitGuestTabs(counts, []).shown, ["all", "new"]);
  assert.equal(splitGuestTabs(counts, []).more.length, GUEST_TABS.length - 2);
  // Открыли по ссылке пустую вкладку — она в ряду на своём месте.
  assert.deepEqual(splitGuestTabs(counts, ["lost"]).shown, ["all", "new", "lost"]);
  // База пустая: «Все (0)» всё равно в ряду.
  assert.deepEqual(splitGuestTabs({ ...counts, all: 0, new: 0 }, []).shown, ["all"]);
  // Чисел нет — ряд целый.
  assert.deepEqual(splitGuestTabs(null, []), { shown: [...GUEST_TABS], more: [] });
  // Пустая одна — меню из одного пункта не заводим.
  const full = Object.fromEntries(GUEST_TABS.map((t) => [t, t === "none" ? 0 : 5])) as typeof counts;
  assert.deepEqual(splitGuestTabs(full, []), { shown: [...GUEST_TABS], more: [] });
});
