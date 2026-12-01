import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AUTO_RELOAD_IDLE_MS, canAutoReload, compareBuild, mayReloadNow, newBuildReaction, RELOAD_TRIED_TTL_MS, reloadAlreadyTried,
  versionCheckDue, VERSION_CHECK_MS,
} from "./version-watch.ts";

test("версию спрашиваем раз в минуту и только на видимой вкладке", () => {
  const base = { visible: true, inFlight: false, lastCheckAt: 0 };
  assert.equal(versionCheckDue({ ...base, now: VERSION_CHECK_MS - 1 }), false);
  assert.equal(versionCheckDue({ ...base, now: VERSION_CHECK_MS }), true);
  assert.equal(versionCheckDue({ ...base, visible: false, now: VERSION_CHECK_MS * 5 }), false);
  assert.equal(versionCheckDue({ ...base, inFlight: true, now: VERSION_CHECK_MS * 5 }), false);
});

test("новая сборка — только при ответе сервера с другой версией", () => {
  assert.equal(compareBuild("abc", "abc"), "same");
  assert.equal(compareBuild("abc", "def"), "new");
  assert.equal(compareBuild("abc", null), "unknown");
  assert.equal(compareBuild(null, "def"), "unknown");
});

test("сама страница обновляется только на станции, без открытых форм, окон, ввода и защиты от ухода", () => {
  const idle = { station: true, openForms: 0, dialogOpen: false, editing: false, unloadGuard: false, lastInputAt: 0, now: AUTO_RELOAD_IDLE_MS };
  assert.equal(canAutoReload(idle), true);
  assert.equal(canAutoReload({ ...idle, station: false }), false, "обычный пользователь — только плашка");
  assert.equal(canAutoReload({ ...idle, unloadGuard: true }), false, "несохранённое на странице");
  assert.equal(canAutoReload({ ...idle, openForms: 1 }), false);
  assert.equal(canAutoReload({ ...idle, dialogOpen: true }), false);
  assert.equal(canAutoReload({ ...idle, editing: true }), false);
  assert.equal(canAutoReload({ ...idle, lastInputAt: 1 }), false);
});

test("перезагрузка ради той же сборки не повторяется 5 минут (нет петли)", () => {
  const tried = { from: "a", to: "b", at: 1_000 };
  assert.equal(reloadAlreadyTried(tried, "a", "b", 2_000), true);
  assert.equal(reloadAlreadyTried(tried, "a", "b", 1_000 + RELOAD_TRIED_TTL_MS), false);
  assert.equal(reloadAlreadyTried(tried, "b", "b", 2_000), false);
  assert.equal(reloadAlreadyTried(tried, "a", "c", 2_000), false);
  assert.equal(reloadAlreadyTried(null, "a", "b", 2_000), false);
});

test("новая сборка: станция обновляется сама, обычный пользователь видит плашку", () => {
  assert.equal(newBuildReaction(true), "auto");
  assert.equal(newBuildReaction(false), "banner");
});

test("перезагрузка без вопроса — не при защите от ухода; кнопка «Обновить» — всегда", () => {
  assert.equal(mayReloadNow("stale", false), true);
  assert.equal(mayReloadNow("stale", true), false);
  assert.equal(mayReloadNow("auto", true), false);
  assert.equal(mayReloadNow("user", true), true);
});
