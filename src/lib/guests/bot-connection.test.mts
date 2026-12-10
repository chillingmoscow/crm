import { test } from "node:test";
import assert from "node:assert/strict";
import { botBaseUrlError as check, botResultSummary, botSyncErrorText, botStatus, isPrivateAddress, normalizeBotBaseUrl, planBotSave, botSavePatch, planBotResync, BOT_BUSY_TEXT } from "./bot-connection.ts";

test("вид сбоя → текст для владельца", () => {
  assert.equal(botSyncErrorText(null), null);
  assert.equal(botSyncErrorText(""), null);
  assert.equal(botSyncErrorText("http-401"), "Бот не пустил: проверьте ключ");
  assert.equal(botSyncErrorText("http-500"), "Бот ответил ошибкой 500");
  assert.equal(botSyncErrorText("http-404"), "Бот ответил ошибкой 404");
  assert.equal(botSyncErrorText("timeout"), "Бот не отвечает");
  assert.equal(botSyncErrorText("network"), "Бот не отвечает");
  assert.equal(botSyncErrorText("blocked"), "Адрес бота ведёт во внутреннюю сеть");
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
  const botBaseUrlError = (u: string) => check(u, { allowLocal: true });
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

test("в рабочей сборке http://127.0.0.1 и localhost запрещены — только https", () => {
  const msg = "Адрес бота должен начинаться с https://";
  assert.equal(check("http://127.0.0.1:8787", { allowLocal: false }), msg);
  assert.equal(check("http://localhost", { allowLocal: false }), msg);
  assert.equal(check("https://bot.example.com", { allowLocal: false }), null);
});

test("адрес-литерал внутренней сети не принимается", () => {
  const msg = "Адрес бота ведёт во внутреннюю сеть";
  for (const allowLocal of [true, false]) {
    assert.equal(check("https://10.0.0.5", { allowLocal }), msg);
    assert.equal(check("https://169.254.169.254/latest", { allowLocal }), msg);
    assert.equal(check("https://[::1]:8443", { allowLocal }), msg);
    assert.equal(check("https://[fd00::1]", { allowLocal }), msg);
    assert.equal(check("https://2130706433", { allowLocal }), msg);
    assert.equal(check("https://127.0.0.1", { allowLocal }), msg);
    assert.equal(check("https://8.8.8.8", { allowLocal }), null);
  }
  // Локальный бот вне рабочей сборки — по http.
  assert.equal(check("http://127.0.0.1:8787", { allowLocal: true }), null);
});

test("внутренние адреса узнаются", () => {
  for (const ip of [
    "127.0.0.1", "127.255.0.9", "0.0.0.0", "0.1.2.3", "10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255",
    "192.168.1.1", "169.254.169.254", "100.64.0.1", "100.127.255.255", "224.0.0.1", "255.255.255.255",
    "::1", "::", "fc00::1", "fd12:3456::1", "fe80::1", "febf::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1",
    "::ffff:7f00:1", "::ffff:a9fe:a9fe", "64:ff9b::a9fe:a9fe", "::127.0.0.1", "FE80::1", "[::1]",
    "ff02::1", "ff0e::1", "2002:7f00:1::", "2002:a00:1::1", "2002:c0a8:101::", "2002:a9fe:a9fe::1",
    "198.18.0.1", "198.19.255.255", "192.0.0.1", "192.0.0.255", "::ffff:198.18.0.1", "2002:c612:1::",
  ]) assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of [
    "93.184.216.34", "8.8.8.8", "172.15.255.255", "172.32.0.1", "100.63.255.255", "100.128.0.1", "11.0.0.1",
    "192.169.0.1", "2606:4700:4700::1111", "2a00:1450:4010:c0e::71", "::ffff:8.8.8.8", "fec0::1",
    "2002:808:808::1", "fe00::1", "198.17.255.255", "198.20.0.1", "192.0.1.1", "192.0.2.1",
  ]) assert.equal(isPrivateAddress(ip), false, ip);
  // Не адрес — считаем опасным.
  assert.equal(isPrivateAddress("bot.example.com"), true);
  assert.equal(isPrivateAddress("1.2.3"), true);
  assert.equal(isPrivateAddress("1.2.3.256"), true);
});

test("сохранение подключения: курсор, ошибка, идущий опрос", () => {
  const now = Date.parse("2026-12-10T10:00:00Z");
  const old = { base_url: "https://a.ru", venue_id: "v1", bot_venue_id: 1, sync_started_at: null as string | null };
  const same = { baseUrl: "https://a.ru", venueId: "v1", botVenueId: 1, keyChanged: false };
  const r = (resetCursor: boolean, clearError: boolean) => ({ resetCursor, clearError, guarded: resetCursor || clearError });
  assert.deepEqual(planBotSave(null, { ...same, keyChanged: true }, now), { resetCursor: false, clearError: true, guarded: false });
  assert.deepEqual(planBotSave(old, same, now), r(false, false));
  assert.deepEqual(planBotSave(old, { ...same, keyChanged: true }, now), r(false, true));
  assert.deepEqual(planBotSave(old, { ...same, baseUrl: "https://b.ru" }, now), r(true, true));
  assert.deepEqual(planBotSave(old, { ...same, venueId: "v2" }, now), r(true, false));
  assert.deepEqual(planBotSave(old, { ...same, botVenueId: 2 }, now), r(true, false));
  const busy = { ...old, sync_started_at: new Date(now - 30_000).toISOString() };
  assert.deepEqual(planBotSave(busy, { ...same, botVenueId: 2 }, now), { error: "Идёт опрос бота — сохраните через минуту" });
  // Новый ключ во время опроса — тоже отказ: захват не снимаем (иначе рядом запустился бы
  // второй проход), а итог идущего записал бы ошибку старого ключа.
  assert.deepEqual(planBotSave(busy, { ...same, keyChanged: true }, now), { error: "Идёт опрос бота — сохраните через минуту" });
  // Без смены ключа, адреса и заведений идущий опрос не мешает.
  assert.deepEqual(planBotSave(busy, same, now), r(false, false));
  assert.deepEqual(botSavePatch(r(false, true)), { last_error: null, last_error_at: null });
  assert.deepEqual(botSavePatch(r(true, false)), { cursor: null });
  assert.deepEqual(botSavePatch(r(false, false)), {});
  // Брошенный захват (старше 2 минут) не мешает.
  const stale = { ...old, sync_started_at: new Date(now - 3 * 60_000).toISOString() };
  assert.deepEqual(planBotSave(stale, { ...same, venueId: "v2" }, now), r(true, false));
});

test("«Загрузить заново»: курсор с начала, опрос сразу; не посреди опроса", () => {
  const now = Date.parse("2026-12-10T10:00:00Z");
  const at = new Date(now).toISOString();
  assert.deepEqual(planBotResync(null, now), { error: "Сначала подключите бота" });
  assert.deepEqual(planBotResync({ enabled: false, sync_started_at: null }, now), { error: "Опрос бота выключен" });
  assert.deepEqual(planBotResync({ enabled: true, sync_started_at: null }, now), { patch: { cursor: null, next_sync_at: at, updated_at: at } });
  assert.deepEqual(planBotResync({ enabled: true, sync_started_at: new Date(now - 30_000).toISOString() }, now), { error: BOT_BUSY_TEXT });
  assert.equal(BOT_BUSY_TEXT, "Идёт опрос бота — попробуйте через минуту");
  // Брошенный захват (старше 2 минут) не мешает.
  assert.ok("patch" in planBotResync({ enabled: true, sync_started_at: new Date(now - 3 * 60_000).toISOString() }, now));
});

test("статус подключения", () => {
  assert.deepEqual(botStatus(null), { label: "Не настроено", tone: "neutral" });
  assert.deepEqual(botStatus({ enabled: false, lastOkAt: null, lastError: "http-401" }), { label: "Выключено", tone: "neutral" });
  assert.deepEqual(botStatus({ enabled: true, lastOkAt: null, lastError: null }), { label: "Ждёт первого опроса", tone: "neutral" });
  assert.deepEqual(botStatus({ enabled: true, lastOkAt: "2026-12-10T10:00:00Z", lastError: "http-401" }), { label: "Требует внимания", tone: "warning" });
  assert.deepEqual(botStatus({ enabled: true, lastOkAt: "2026-12-10T10:00:00Z", lastError: null }), { label: "Работает", tone: "success" });
});
