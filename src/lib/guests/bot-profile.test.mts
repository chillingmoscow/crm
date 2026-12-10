import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BOT_MIX_NO_NAME,
  botStrengthText,
  botTasteRows,
  parseGuestBotProfile,
} from "./bot-profile.ts";

const full = {
  tz: "Europe/Moscow",
  changedAt: "2026-12-10T12:00:00Z",
  telegram: true,
  taste: {
    strength: 6,
    likedDirections: ["Ягодные", " ", "Ягодные", 5, "Цитрусовые"],
    dislikedDirections: ["Табачные"],
    sour: "like",
    cool: "dislike",
    wishlist: ["Лесная ягода"],
    dismissed: [],
    unknownField: 1,
  },
  mixes: [
    { mixId: "1", name: "Старый", servedAt: "2026-11-01T10:00:00Z", venueId: 1, rating: 3, review: null, dislikes: [] },
    { mixId: "88", name: "Ягодный лёд", servedAt: "2026-11-30T20:15:00Z", venueId: 1, rating: 5, review: " Огонь ", dislikes: ["Сладко", ""] },
    { mixId: "89", name: null, servedAt: "2026-11-30T22:30:00Z", rating: 9, review: "  ", dislikes: "x" },
    { mixId: "90", name: "Без даты", servedAt: null },
    { mixId: "91", name: "Кривая дата", servedAt: "вчера" },
    "мусор",
  ],
  favorites: [
    { mixId: "88", name: "Ягодный лёд", addedAt: "2026-12-01T10:00:00Z" },
    { mixId: "92", name: null, addedAt: "2026-12-02T10:00:00Z" },
    { mixId: "93", name: "Без даты" },
  ],
};

test("parseGuestBotProfile: нет профиля — null", () => {
  assert.equal(parseGuestBotProfile(null), null);
  assert.equal(parseGuestBotProfile(undefined), null);
  assert.equal(parseGuestBotProfile("x"), null);
  assert.equal(parseGuestBotProfile([]), null);
});

test("parseGuestBotProfile: полный снимок, даты — календарные дни в поясе заведения", () => {
  const p = parseGuestBotProfile(full);
  assert.ok(p);
  assert.equal(p.changedAt, "2026-12-10");
  assert.equal(p.telegram, true);
  assert.deepEqual(p.taste, {
    strength: 6,
    likedDirections: ["Ягодные", "Цитрусовые"],
    dislikedDirections: ["Табачные"],
    sour: "like",
    cool: "dislike",
    wishlist: ["Лесная ягода"],
    dismissed: [],
  });
  // Новые сверху; без даты и с кривой датой — пропущены; 22:30 UTC — уже 1 декабря в Москве.
  assert.deepEqual(p.mixes, [
    { name: BOT_MIX_NO_NAME, servedAt: "2026-12-01", rating: null, review: null, dislikes: [] },
    { name: "Ягодный лёд", servedAt: "2026-11-30", rating: 5, review: "Огонь", dislikes: ["Сладко"] },
    { name: "Старый", servedAt: "2026-11-01", rating: 3, review: null, dislikes: [] },
  ]);
  assert.deepEqual(p.favorites, [
    { name: "Ягодный лёд", addedAt: "2026-12-01" },
    { name: BOT_MIX_NO_NAME, addedAt: "2026-12-02" },
  ]);
});

test("parseGuestBotProfile: кривые поля отбрасываются, блок не падает", () => {
  const p = parseGuestBotProfile({
    changedAt: "не дата",
    telegram: "да",
    taste: { strength: 11, likedDirections: "Ягодные", sour: "yes", cool: null },
    mixes: "нет",
    favorites: [{ name: 5, addedAt: "2026-12-02T10:00:00Z" }],
  });
  assert.deepEqual(p, {
    changedAt: null,
    telegram: false,
    taste: {
      strength: null,
      likedDirections: [],
      dislikedDirections: [],
      sour: null,
      cool: null,
      wishlist: [],
      dismissed: [],
    },
    mixes: [],
    favorites: [{ name: BOT_MIX_NO_NAME, addedAt: "2026-12-02" }],
  });
  assert.equal(parseGuestBotProfile({ taste: [], strength: 3 })?.taste, null);
  assert.equal(parseGuestBotProfile({ taste: { strength: 0 } })?.taste?.strength, null);
  assert.equal(parseGuestBotProfile({ taste: { strength: 5.5 } })?.taste?.strength, null);
  assert.equal(parseGuestBotProfile({ taste: { strength: 10 } })?.taste?.strength, 10);
  // Оценка — целое 1–5.
  const rated = parseGuestBotProfile({ mixes: [{ name: "A", servedAt: "2026-11-01T10:00:00Z", rating: 0 }] });
  assert.equal(rated?.mixes[0].rating, null);
});

test("parseGuestBotProfile: пояс из ответа; нет или кривой — Москва", () => {
  const at = { changedAt: "2026-11-30T22:30:00Z" };
  assert.equal(parseGuestBotProfile({ ...at, tz: "UTC" })?.changedAt, "2026-11-30");
  assert.equal(parseGuestBotProfile({ ...at, tz: "Asia/Yekaterinburg" })?.changedAt, "2026-12-01");
  assert.equal(parseGuestBotProfile(at)?.changedAt, "2026-12-01");
  assert.equal(parseGuestBotProfile({ ...at, tz: "Нет/Такого" })?.changedAt, "2026-12-01");
});

test("botStrengthText", () => {
  assert.equal(botStrengthText(6), "6 из 10");
  assert.equal(botStrengthText(null), null);
});

test("botTasteRows: «кислинка» и «холодок» словами, пустые строки не показываются", () => {
  const p = parseGuestBotProfile(full)!;
  assert.deepEqual(botTasteRows(p.taste), [
    { label: "Крепость", items: ["6 из 10"], plain: true },
    { label: "Любит", items: ["Ягодные", "Цитрусовые", "кислинка"], plain: false },
    { label: "Не любит", items: ["Табачные", "холодок"], plain: false },
    { label: "Хочет попробовать", items: ["Лесная ягода"], plain: false },
  ]);
  assert.deepEqual(botTasteRows(null), []);
  assert.deepEqual(
    botTasteRows({
      strength: null,
      likedDirections: [],
      dislikedDirections: [],
      sour: "dislike",
      cool: "like",
      wishlist: [],
      dismissed: ["Мята"],
    }),
    [
      { label: "Любит", items: ["холодок"], plain: false },
      { label: "Не любит", items: ["кислинка"], plain: false },
      { label: "Не моё", items: ["Мята"], plain: false },
    ],
  );
});
