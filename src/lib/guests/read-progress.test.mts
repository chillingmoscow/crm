import { test } from "node:test";
import assert from "node:assert/strict";
import { guestQrStatsLines, guestReadLive, guestReadPollDelay, guestReadProgress, venueTime } from "./read-progress.ts";

const tz = "Europe/Moscow";
const now = new Date("2026-12-01T18:00:00Z"); // 21:00 МСК
const job = (over: Record<string, unknown>) =>
  ({
    state: "running",
    phase: "first",
    cursor: 0,
    error: null,
    queuedAt: "2026-12-01T18:46:00Z",
    started: true,
    read: null,
    total: null,
    saving: null,
    retryAt: null,
    finishedAt: null,
    ...over,
  }) as never;

test("venueTime: время заведения, другой день — с датой", () => {
  assert.equal(venueTime("2026-12-01T18:46:00Z", tz, now), "21:46");
  assert.equal(venueTime("2026-11-30T18:46:00Z", tz, now), "30\u00a0ноя, 21:46");
  // Неизвестный пояс не роняет строку.
  assert.match(venueTime("2026-12-01T18:46:00Z", "Нет/Такого", now), /\d\d:\d\d/);
});

test("guestReadProgress: очередь → чтение по проходам → сохранение → готово", () => {
  assert.equal(guestReadProgress(null, tz, now), null);
  assert.deepEqual(guestReadProgress(job({ state: "pending", started: false }), tz, now), { text: "В очереди с 21:46", tone: "muted" });
  assert.equal(guestReadProgress(job({ read: 1200 }), tz, now)?.text, "Читаю клиентов Quick Resto: 1\u00a0200 · проход 1/2");
  assert.equal(guestReadProgress(job({ phase: "verify", read: 40 }), tz, now)?.text, "Читаю клиентов Quick Resto: 40 · проход 2/2");
  assert.equal(guestReadProgress(job({ phase: "publish", saving: 2000, total: 5753 }), tz, now)?.text, "Сохраняю 2\u00a0000 из 5\u00a0753");
  assert.equal(guestReadProgress(job({ phase: "publish", saving: 500 }), tz, now)?.text, "Сохраняю 500");
  assert.deepEqual(guestReadProgress(job({ state: "done", finishedAt: "2026-12-01T18:56:00Z" }), tz, now), { text: "Готово 21:56", tone: "muted" });
});

test("guestReadProgress: сбой — повтор и ошибка", () => {
  const retry = guestReadProgress(job({ state: "pending", retryAt: "2026-12-01T18:58:00Z", error: "Quick Resto не отвечает" }), tz, now);
  assert.deepEqual(retry, { text: "Повтор в 21:58: Quick Resto не отвечает", tone: "error" });
  const failed = guestReadProgress(job({ state: "error", finishedAt: "2026-12-01T18:56:00Z", error: "Нет доступа" }), tz, now);
  assert.deepEqual(failed, { text: "Не удалось обновить (21:56): Нет доступа", tone: "error" });
});

test("guestReadProgress: пауза Quick Resto — ожидание, не сбой; свой повтор важнее", () => {
  assert.deepEqual(guestReadProgress(job({ state: "pending", started: false, pausedUntil: "2026-12-01T18:58:00Z" }), tz, now), {
    text: "Quick Resto просил подождать до 21:58",
    tone: "muted",
  });
  assert.equal(guestReadProgress(job({ phase: "publish", saving: 10, pausedUntil: "2026-12-01T18:58:00Z" }), tz, now)?.text, "Quick Resto просил подождать до 21:58");
  assert.equal(
    guestReadProgress(job({ state: "pending", retryAt: "2026-12-01T18:59:00Z", pausedUntil: "2026-12-01T18:58:00Z", error: "сбой" }), tz, now)?.tone,
    "error",
  );
});

test("guestReadPollDelay: раз в 10 с, при повторе или паузе — к их концу", () => {
  const t = Date.parse("2026-12-01T18:00:00Z");
  assert.equal(guestReadPollDelay(job({}), t), 10000);
  assert.equal(guestReadPollDelay(job({ retryAt: "2026-12-01T18:01:00Z" }), t), 61000);
  assert.equal(guestReadPollDelay(job({ retryAt: "2026-12-01T18:01:00Z", pausedUntil: "2026-12-01T18:05:00Z" }), t), 301000);
  assert.equal(guestReadPollDelay(job({ pausedUntil: "2026-12-01T18:00:03Z" }), t), 10000);
  assert.equal(guestReadPollDelay(null, t), 10000);
});

test("guestReadLive", () => {
  assert.equal(guestReadLive(null), false);
  assert.equal(guestReadLive(job({ state: "pending" })), true);
  assert.equal(guestReadLive(job({ state: "running" })), true);
  assert.equal(guestReadLive(job({ state: "done" })), false);
});

test("guestQrStatsLines: даты регистрации и чеки", () => {
  assert.deepEqual(guestQrStatsLines(undefined, 10, tz), []);
  const base = { dated: 1200, checksPhase: null, checksRead: null, checksFullAt: null } as const;
  assert.deepEqual(guestQrStatsLines(base, 5753, tz), ["Даты регистрации: прочитано 1\u00a0200 из 5\u00a0753", "Чеки: ещё не читались"]);
  assert.equal(guestQrStatsLines({ ...base, checksPhase: "backfill", checksRead: 3500 }, 0, tz)[1], "Чеки: идёт полный проход, прочитано строк 3\u00a0500");
  assert.equal(guestQrStatsLines({ ...base, checksPhase: "incremental", checksFullAt: "2026-11-28T21:30:00Z" }, 0, tz, new Date("2026-12-01T12:00:00Z"))[1], "Чеки: полный проход завершён 29\u00a0ноя");
  assert.equal(guestQrStatsLines(base, 0, tz)[0], "Даты регистрации: прочитано 1\u00a0200");
});
