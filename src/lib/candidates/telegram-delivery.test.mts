import test from "node:test";
import assert from "node:assert/strict";

import { TelegramNetworkError } from "../integrations/telegram-transport.ts";
import { TelegramUnconfirmedError, deliverOnce } from "./telegram-delivery.ts";

/** `saved` — что легло бы в базу: копия отметки на каждый вызов persist. */
function job(payload: Record<string, unknown> = {}) {
  const saved: unknown[] = [];
  return { payload, saved, persist: async () => void saved.push(payload.telegram) };
}
const sent = async () => ({ ok: true, result: { message_id: 1 } });
const failing = (error: unknown) => async () => { throw error; };

test("удачная отправка: отметка «начал» до запроса, «готово» после", async () => {
  const j = job();
  await deliverOnce(j.payload, j.persist, async () => {
    assert.deepEqual(j.saved, ["started"]);
    return sent();
  });
  assert.deepEqual(j.saved, ["started", "done"]);
});

test("соединение не установилось: отметка снимается, следующий проход отправит", async () => {
  const j = job();
  await assert.rejects(
    deliverOnce(j.payload, j.persist, failing(new TelegramNetworkError("not_sent"))),
    { message: "Не удалось связаться с Telegram" },
  );
  assert.equal("telegram" in j.payload, false);
  await deliverOnce(j.payload, j.persist, sent);
  assert.equal(j.payload.telegram, "done");
});

test("Telegram отказал: причина видна, отправку можно повторить", async () => {
  const j = job();
  await assert.rejects(
    deliverOnce(j.payload, j.persist, async () => ({ ok: false, description: "Bad Request: chat not found" })),
    { message: "Telegram отклонил сообщение: Bad Request: chat not found" },
  );
  assert.equal("telegram" in j.payload, false);
});

test("ответа нет: сообщение могло дойти — отметка остаётся, повтора не будет", async () => {
  for (const send of [
    failing(new TelegramNetworkError("unknown")),
    failing(new Error("socket hang up")),
    async () => ({ ok: false, uncertain: true, description: "Некорректный ответ Telegram (502)" }),
  ]) {
    const j = job();
    await assert.rejects(deliverOnce(j.payload, j.persist, send), TelegramUnconfirmedError);
    assert.equal(j.payload.telegram, "started");
  }
});

test("прерванная отправка не повторяется сама", async () => {
  const j = job({ telegram: "started" });
  await assert.rejects(
    deliverOnce(j.payload, j.persist, async () => assert.fail("повторная отправка")),
    TelegramUnconfirmedError,
  );
});

test("отправленное не отправляется второй раз", async () => {
  const j = job({ telegram: "done" });
  await deliverOnce(j.payload, j.persist, async () => assert.fail("повторная отправка"));
  assert.deepEqual(j.saved, []);
});
