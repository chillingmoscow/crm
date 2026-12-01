import { test } from "node:test";
import assert from "node:assert/strict";
import {
  alertLateMinutes,
  hideAcked,
  hookahAlertText,
  orderMatchText,
  parseHallAlerts,
  serverClockOffset,
  stationSeatErrorText,
  type HallAlerts,
  type OrderMatchAlert,
} from "./alerts.ts";

const base = { reservationId: "r1", time: "19:30", guest: "Анастасия Петрова", tables: ["8"], mix: "двойное яблоко" };

test("текст напоминания: время, имя гостя, стол и что приготовить", () => {
  assert.equal(hookahAlertText(base), "Приготовить кальян к 19:30 — Анастасия, стол 8 · двойное яблоко");
});

test("без «что приготовить» — без хвоста", () => {
  assert.equal(hookahAlertText({ ...base, mix: null }), "Приготовить кальян к 19:30 — Анастасия, стол 8");
  assert.equal(hookahAlertText({ ...base, mix: "  " }), "Приготовить кальян к 19:30 — Анастасия, стол 8");
});

test("несколько столов — «столы 8, 9»", () => {
  assert.equal(hookahAlertText({ ...base, tables: ["8", "9"], mix: null }), "Приготовить кальян к 19:30 — Анастасия, столы 8, 9");
});

test("гость без имени", () => {
  assert.equal(hookahAlertText({ ...base, guest: null, mix: null }), "Приготовить кальян к 19:30 — без имени, стол 8");
  assert.equal(hookahAlertText({ ...base, guest: "  ", mix: null }), "Приготовить кальян к 19:30 — без имени, стол 8");
});

test("без столов — только гость", () => {
  assert.equal(hookahAlertText({ ...base, tables: [], mix: null }), "Приготовить кальян к 19:30 — Анастасия");
});

test("разбор ответа базы: лишнее и битое отбрасывается", () => {
  assert.deepEqual(parseHallAlerts(null), { hookah: [], matches: [], now: null });
  assert.deepEqual(parseHallAlerts({ hookah: "x" }), { hookah: [], matches: [], now: null });
  const raw = {
    hookah: [
      { reservationId: "r1", time: "19:30", guest: "Анастасия", tables: ["8", 9, null], mix: null, extra: 1 },
      { reservationId: 5, time: "19:30" },
      { reservationId: "r2", time: null },
    ],
    matches: [],
    now: "2026-12-01T19:30:00+00:00",
  };
  assert.deepEqual(parseHallAlerts(raw), {
    hookah: [{ reservationId: "r1", time: "19:30", guest: "Анастасия", tables: ["8"], mix: null }],
    matches: [],
    now: "2026-12-01T19:30:00+00:00",
  });
});

test("отмеченные «Передал(а)» не возвращаются со свежим ответом, пока запись идёт", () => {
  const alerts: HallAlerts = {
    hookah: [base, { ...base, reservationId: "r2" }],
    matches: [],
    now: null,
  };
  assert.deepEqual(hideAcked(alerts, new Set(["hookah:r1"])).hookah.map((a) => a.reservationId), ["r2"]);
  assert.equal(hideAcked(alerts, new Set()), alerts);
});

const match: OrderMatchAlert = {
  reservationId: "r1",
  revision: 3,
  orderId: 501,
  guest: "Алексей Смирнов",
  gender: "male",
  time: "15:00",
  startsAt: "2026-12-01T12:00:00.000Z",
  tables: ["8"],
  tableCode: "8",
};

test("«это резерв?»: имя, время резерва и стол заказа", () => {
  assert.equal(orderMatchText(match), "Похоже, пришёл Алексей (резерв на 15:00, стол 8)?");
});

test("«это резерв?»: женский род — «пришла»; пол неизвестен — «пришёл(а)»", () => {
  assert.equal(orderMatchText({ ...match, guest: "Анна", gender: "female" }), "Похоже, пришла Анна (резерв на 15:00, стол 8)?");
  assert.equal(orderMatchText({ ...match, guest: "Саша", gender: null }), "Похоже, пришёл(а) Саша (резерв на 15:00, стол 8)?");
});

test("«это резерв?»: гость без имени — «пришли гости»", () => {
  assert.equal(orderMatchText({ ...match, guest: null, gender: null }), "Похоже, пришли гости (резерв на 15:00, стол 8)?");
  assert.equal(orderMatchText({ ...match, guest: "  ", gender: "male" }), "Похоже, пришли гости (резерв на 15:00, стол 8)?");
});

test("разбор «это резерв?»: поля совпадения, пол только male/female", () => {
  const raw = {
    hookah: [],
    matches: [
      { ...match, tables: ["7", "8", 9], extra: true },
      { ...match, reservationId: "r2", gender: "Мужской" },
      { ...match, reservationId: "r3", revision: "3" },
      { ...match, reservationId: "r4", orderId: 1.5 },
      { ...match, reservationId: "r5", tableCode: null },
    ],
  };
  assert.deepEqual(parseHallAlerts(raw).matches, [
    { ...match, tables: ["7", "8"] },
    { ...match, reservationId: "r2", gender: null },
  ]);
});

test("«Нет» на одном заказе не скрывает другой заказ того же резерва", () => {
  const alerts: HallAlerts = { hookah: [], matches: [match, { ...match, orderId: 502 }], now: null };
  assert.deepEqual(hideAcked(alerts, new Set(["order_match:r1:501"])).matches.map((m) => m.orderId), [502]);
});

test("опоздание для вопроса — по часам базы, целыми минутами между началами минут", () => {
  const start = "2026-12-01T12:00:30.000Z";
  const at = (iso: string) => Date.parse(iso);
  // 12:16:05 по базе: 16 минут (как у посадки), а не floor(15:35) = 15.
  assert.equal(alertLateMinutes(start, at("2026-12-01T12:16:05Z")), 16);
  assert.equal(alertLateMinutes(start, at("2026-12-01T11:50:00Z")), 0);
  // Часы устройства отстают на 2 минуты — считаем по базе.
  const offset = serverClockOffset("2026-12-01T12:16:05Z", at("2026-12-01T12:14:05Z"));
  assert.equal(offset, 120_000);
  assert.equal(alertLateMinutes(start, at("2026-12-01T12:14:05Z"), offset), 16);
  assert.equal(serverClockOffset(null, 1), 0);
  assert.equal(alertLateMinutes("bad", 0), 0);
});

test("отказ базы на станции: вместо «Обновите зал» — «проверьте карточку ещё раз»", () => {
  assert.equal(stationSeatErrorText("Резерв уже изменился. Обновите зал"), "Резерв уже изменился — проверьте карточку ещё раз");
  assert.equal(
    stationSeatErrorText("Резерв уже в другом состоянии. Обновите зал"),
    "Резерв уже в другом состоянии — проверьте карточку ещё раз",
  );
  assert.equal(stationSeatErrorText("Нет права менять брони"), "Нет права менять брони");
});
