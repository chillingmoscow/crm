import assert from "node:assert/strict";
import test from "node:test";

import { chooseTelegramLogin, needsTelegram, telegramConfigured } from "./gate.ts";

const org = { accountId: "a", owned: false, requireTelegram: true, loginClientId: "123", hasBot: true };
const off = { ...org, requireTelegram: false };
const needs = (over: Partial<Parameters<typeof needsTelegram>[0]> = {}) =>
  needsTelegram({ telegramId: null, orgs: [org], station: false, impersonating: false, ...over });

test("нет ID, а организация требует — заслон", () => {
  assert.equal(needs(), true);
  assert.equal(needs({ telegramId: "  " }), true, "пробелы — не ID");
  assert.equal(needs({ orgs: [off, org] }), true, "хватает одной из организаций");
});

test("ID есть — проходит", () => {
  assert.equal(needs({ telegramId: "100" }), false);
});

test("станция и просмотр за другого — без заслона", () => {
  assert.equal(needs({ station: true }), false);
  assert.equal(needs({ impersonating: true }), false);
});

test("подключиться нечем или не требуют — никого не запираем", () => {
  assert.equal(needs({ orgs: [{ ...org, hasBot: false }] }), false, "нет бота");
  assert.equal(needs({ orgs: [{ ...org, loginClientId: null }] }), false, "нет Client ID");
  assert.equal(needs({ orgs: [{ ...org, loginClientId: " " }] }), false, "пустой Client ID");
  assert.equal(needs({ orgs: [off] }), false, "выключено");
  assert.equal(needs({ orgs: [off], telegramId: " " }), false, "выключено, вместо ID пробелы");
  assert.equal(needs({ orgs: [] }), false, "нет организаций");
  assert.equal(
    needs({ orgs: [{ ...org, loginClientId: null }, off] }),
    false,
    "требует одна организация, а вход настроен в другой",
  );
});

test("вход настроен: нужны и бот, и Client ID, переключатель не важен", () => {
  assert.equal(telegramConfigured(off), true);
  assert.equal(telegramConfigured({ ...org, hasBot: false }), false);
  assert.equal(telegramConfigured({ ...org, loginClientId: null }), false);
});

test("кнопка — организации, которая требует, даже если активна другая", () => {
  const b = { ...org, accountId: "b", loginClientId: " 456 " };
  const pick = (orgs: (typeof org)[], active: string | null, trial = false) =>
    chooseTelegramLogin(orgs, active, trial)?.accountId ?? null;
  assert.equal(pick([off, b], "a"), "b", "требует b, активна a");
  assert.equal(pick([org, b], "b"), "b", "требуют обе — активная");
  assert.equal(pick([b, org], null), "a", "порядок строк не важен");
  assert.equal(pick([off, { ...b, requireTelegram: false }], "b"), "b", "не требует никто — активная");
  assert.equal(pick([{ ...b, hasBot: false }, off], "b"), "a", "без бота не предлагаем");
  assert.equal(pick([{ ...b, loginClientId: null }], "b"), null);
  assert.deepEqual(chooseTelegramLogin([b], null), { accountId: "b", clientId: "456" });

  assert.equal(pick([off, b], "a", true), "a", "проба — только активная организация");
  assert.equal(pick([b], "a", true), null);
});
