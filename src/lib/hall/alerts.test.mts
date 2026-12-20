import { test } from "node:test";
import assert from "node:assert/strict";
import {
  hideAcked,
  hookahAlertItems,
  parseHallAlerts,
  type HallAlerts,
} from "./alerts.ts";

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

test("разбор ответа базы: лишнее и битое отбрасывается, подсказок о кассе нет", () => {
  assert.deepEqual(parseHallAlerts(null), { hookah: [] });
  assert.deepEqual(parseHallAlerts({ hookah: "x" }), { hookah: [] });
  const raw = {
    hookah: [
      { reservationId: "r1", time: "19:30", guest: "Анастасия", tables: ["8", 9, null], mix: null, extra: 1 },
      { reservationId: 5, time: "19:30" },
      { reservationId: "r2", time: null },
    ],
    matches: [{ reservationId: "r3" }],
    now: "2026-12-01T19:30:00+00:00",
  };
  assert.deepEqual(parseHallAlerts(raw), {
    hookah: [{ reservationId: "r1", time: "19:30", guest: "Анастасия", tables: ["8"], mix: null }],
  });
});

test("отмеченные «Передал(а)» не возвращаются со свежим ответом, пока запись идёт", () => {
  const alerts: HallAlerts = { hookah: [base, { ...base, reservationId: "r2" }] };
  assert.deepEqual(hideAcked(alerts, new Set(["hookah:r1"])).hookah.map((a) => a.reservationId), ["r2"]);
  assert.equal(hideAcked(alerts, new Set()), alerts);
});
