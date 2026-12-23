import { test } from "node:test";
import assert from "node:assert/strict";
import { birthdayBadge, daysUntilBirthday, formatGuestBirthday, originGroups, plural, sinceLabel } from "./card.ts";

test("дни до дня рождения", () => {
  assert.equal(daysUntilBirthday(30, 11, "2026-11-30"), 0);
  assert.equal(daysUntilBirthday(3, 12, "2026-11-30"), 3);
  assert.equal(daysUntilBirthday(29, 11, "2026-11-30"), 364);
  assert.equal(daysUntilBirthday(2, 1, "2026-12-31"), 2);
  assert.equal(daysUntilBirthday(29, 2, "2027-02-27"), 1);
  assert.equal(daysUntilBirthday(null, 2, "2027-02-27"), null);
});

test("бейдж дня рождения", () => {
  assert.equal(birthdayBadge(0), "День рождения сегодня");
  assert.equal(birthdayBadge(1), "День рождения завтра");
  assert.equal(birthdayBadge(3), "День рождения через 3 дня");
  assert.equal(birthdayBadge(11), "День рождения через 11 дней");
  assert.equal(birthdayBadge(15), null);
});

test("склонение", () => {
  assert.equal(plural(1, "визит", "визита", "визитов"), "визит");
  assert.equal(plural(22, "визит", "визита", "визитов"), "визита");
  assert.equal(plural(12, "визит", "визита", "визитов"), "визитов");
});

test("с какого месяца гость", () => {
  assert.equal(sinceLabel("2025-03-03"), "с марта 2025");
  assert.equal(sinceLabel("2026-05-01T10:00:00Z"), "с мая 2026");
  assert.equal(sinceLabel("bad"), null);
});

test("источники: одна строка на источник и дату", () => {
  assert.deepEqual(
    originGroups([
      { source: "notion", createdAt: "2021-05-06" },
      { source: "notion", createdAt: "2021-05-06" },
      { source: "glide", createdAt: "2021-05-06" },
      { source: "notion", createdAt: "2022-01-02" },
      { source: "notion", createdAt: "2021-05-06" },
      { source: "bot", createdAt: null },
      { source: "bot", createdAt: null },
    ]),
    [
      { source: "notion", createdAt: "2021-05-06", pages: 3 },
      { source: "glide", createdAt: "2021-05-06", pages: 1 },
      { source: "notion", createdAt: "2022-01-02", pages: 1 },
      { source: "bot", createdAt: null, pages: 2 },
    ],
  );
  assert.deepEqual(originGroups([]), []);
});

test("formatGuestBirthday: как даты таблиц, год — только если записан", () => {
  assert.equal(formatGuestBirthday({ day: 5, month: 6, year: 1990 }), "5\u00a0июн\u00a01990");
  assert.equal(formatGuestBirthday({ day: 5, month: 6, year: null }), "5\u00a0июн");
  assert.equal(formatGuestBirthday({ day: 29, month: 2, year: null }), "29\u00a0фев");
  assert.equal(formatGuestBirthday({ day: 5, month: null, year: 1990 }), "—");
});
