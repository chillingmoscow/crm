import { test } from "node:test";
import assert from "node:assert/strict";
import { hideAcked, hookahAlertText, parseHallAlerts, type HallAlerts } from "./alerts.ts";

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
  assert.deepEqual(parseHallAlerts(null), { hookah: [], matches: [] });
  assert.deepEqual(parseHallAlerts({ hookah: "x" }), { hookah: [], matches: [] });
  const raw = {
    hookah: [
      { reservationId: "r1", time: "19:30", guest: "Анастасия", tables: ["8", 9, null], mix: null, extra: 1 },
      { reservationId: 5, time: "19:30" },
      { reservationId: "r2", time: null },
    ],
    matches: [],
  };
  assert.deepEqual(parseHallAlerts(raw), {
    hookah: [{ reservationId: "r1", time: "19:30", guest: "Анастасия", tables: ["8"], mix: null }],
    matches: [],
  });
});

test("отмеченные «Передал(а)» не возвращаются со свежим ответом, пока запись идёт", () => {
  const alerts: HallAlerts = {
    hookah: [base, { ...base, reservationId: "r2" }],
    matches: [],
  };
  assert.deepEqual(hideAcked(alerts, new Set(["hookah:r1"])).hookah.map((a) => a.reservationId), ["r2"]);
  assert.equal(hideAcked(alerts, new Set()), alerts);
});
