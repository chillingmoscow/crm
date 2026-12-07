import { test } from "node:test";
import assert from "node:assert/strict";
import {
  alertLateMinutes,
  hideAcked,
  hookahAlertItems,
  orderMatchText,
  parseHallAlerts,
  serverClockOffset,
  stationSeatErrorText,
  type HallAlerts,
  type OrderMatchAlert, paidAlertText } from "./alerts.ts";

const base = { reservationId: "r1", time: "19:30", guest: "Анастасия Петрова", tables: ["8"], mix: "двойное яблоко" };

test("напоминание — подписанными строками: стол, гость, время, что приготовить", () => {
  assert.deepEqual(hookahAlertItems(base), [
    { label: "Стол", value: "8" },
    { label: "Гость", value: "Анастасия Петрова" },
    { label: "Время", value: "19:30" },
    { label: "Что приготовить", value: "двойное яблоко" },
  ]);
});

test("старый резерв без «что приготовить» — «На выбор мастера»", () => {
  assert.equal(hookahAlertItems({ ...base, mix: null }).at(-1)?.value, "На выбор мастера");
  assert.equal(hookahAlertItems({ ...base, mix: "  " }).at(-1)?.value, "На выбор мастера");
});

test("несколько столов — «Столы 8, 9»", () => {
  assert.deepEqual(hookahAlertItems({ ...base, tables: ["8", "9"] })[0], { label: "Столы", value: "8, 9" });
});

test("гость без имени", () => {
  assert.deepEqual(hookahAlertItems({ ...base, guest: null })[1], { label: "Гость", value: "Без имени" });
  assert.deepEqual(hookahAlertItems({ ...base, guest: "  " })[1], { label: "Гость", value: "Без имени" });
});

test("без столов — строки стола нет", () => {
  assert.deepEqual(hookahAlertItems({ ...base, tables: [] }).map((x) => x.label), ["Гость", "Время", "Что приготовить"]);
});

test("разбор ответа базы: лишнее и битое отбрасывается", () => {
  assert.deepEqual(parseHallAlerts(null), { hookah: [], matches: [], paid: [], now: null });
  assert.deepEqual(parseHallAlerts({ hookah: "x" }), { hookah: [], matches: [], paid: [], now: null });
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
    paid: [],
    now: "2026-12-01T19:30:00+00:00",
  });
});

test("отмеченные «Передал(а)» не возвращаются со свежим ответом, пока запись идёт", () => {
  const alerts: HallAlerts = {
    hookah: [base, { ...base, reservationId: "r2" }],
    matches: [],
    paid: [],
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
  const alerts: HallAlerts = { hookah: [], matches: [match, { ...match, orderId: 502 }], paid: [], now: null };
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

test("«стол рассчитан»: разбор, текст и скрытие после ответа", () => {
  const alerts = parseHallAlerts({
    paid: [{ reservationId: "r1", revision: 3, guest: "Алексей Т.", tables: ["5"] }, { reservationId: "r2", tables: ["6"] }],
  });
  assert.deepEqual(alerts.paid, [{ reservationId: "r1", revision: 3, guest: "Алексей Т.", tables: ["5"] }]);
  assert.equal(paidAlertText(alerts.paid[0]), "Стол 5 рассчитан (Алексей). Закрыть?");
  assert.equal(paidAlertText({ guest: null, tables: ["5", "6"] }), "Столы 5, 6 рассчитаны. Закрыть?");
  assert.deepEqual(hideAcked(alerts, new Set(["paid:r1"])).paid, []);
});
