import { test } from "node:test";
import assert from "node:assert/strict";
import { botBaseUrlError, botResultSummary, botSyncErrorText, normalizeBotBaseUrl } from "./bot-connection.ts";

test("вид сбоя → текст для владельца", () => {
  assert.equal(botSyncErrorText(null), null);
  assert.equal(botSyncErrorText(""), null);
  assert.equal(botSyncErrorText("http-401"), "Бот не пустил: проверьте ключ");
  assert.equal(botSyncErrorText("http-500"), "Бот ответил ошибкой 500");
  assert.equal(botSyncErrorText("http-404"), "Бот ответил ошибкой 404");
  assert.equal(botSyncErrorText("timeout"), "Бот не отвечает");
  assert.equal(botSyncErrorText("network"), "Бот не отвечает");
  assert.equal(botSyncErrorText("parse"), "Бот ответил непонятно");
  assert.equal(botSyncErrorText("cursor"), "Опрос пересёкся с другим — повторится сам");
  assert.equal(botSyncErrorText("key"), "Ключ не читается: сохраните ключ заново");
});

test("сбой базы — сохранённый русский текст как есть", () => {
  assert.equal(botSyncErrorText("База отклонила порцию бота"), "База отклонила порцию бота");
  assert.equal(botSyncErrorText("Заведение подключения в архиве"), "Заведение подключения в архиве");
});

test("итоги прохода из last_result", () => {
  assert.equal(botResultSummary(null), null);
  assert.equal(botResultSummary("x"), null);
  assert.deepEqual(
    botResultSummary({ pages: 2, created: 3, linked: 4, updated: 5, removed: 1, skipped: 0, failure: null, more: true, dbError: null }),
    { created: 3, linked: 4, updated: 5, more: true },
  );
  // Кривые числа — ноль, а не NaN.
  assert.deepEqual(botResultSummary({ created: "a", linked: -1, updated: 2.7 }), { created: 0, linked: 0, updated: 2, more: false });
});

test("адрес бота: https, локально http://127.0.0.1 и localhost", () => {
  assert.equal(botBaseUrlError("https://bot.example.com"), null);
  assert.equal(botBaseUrlError("https://bot.example.com/base/"), null);
  assert.equal(botBaseUrlError("http://127.0.0.1:8787"), null);
  assert.equal(botBaseUrlError("http://localhost"), null);
  assert.equal(botBaseUrlError("http://localhost:3000/x"), null);
  const msg = "Адрес бота должен начинаться с https://";
  assert.equal(botBaseUrlError("http://bot.example.com"), msg);
  assert.equal(botBaseUrlError("http://localhost.evil.com"), msg);
  assert.equal(botBaseUrlError("ftp://bot.example.com"), msg);
  assert.equal(botBaseUrlError("bot.example.com"), msg);
  assert.equal(botBaseUrlError("https://"), msg);
  assert.equal(botBaseUrlError(""), "Укажите адрес бота");
  assert.equal(botBaseUrlError("https://user@evil.com"), "В адресе бота не должно быть «@» и пробелов");
  assert.equal(botBaseUrlError("http://localhost:80@evil.com"), "В адресе бота не должно быть «@» и пробелов");
  assert.equal(botBaseUrlError("https://bot.example.com/a b"), "В адресе бота не должно быть «@» и пробелов");
  assert.equal(botBaseUrlError(`https://${"a".repeat(500)}.ru`), "Адрес бота слишком длинный");
});

test("адрес бота нормализуется: пробелы по краям и хвостовые слэши", () => {
  assert.equal(normalizeBotBaseUrl("  https://bot.example.com///  "), "https://bot.example.com");
  assert.equal(normalizeBotBaseUrl("https://bot.example.com/base/"), "https://bot.example.com/base");
});
