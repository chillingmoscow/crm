import { test } from "node:test";
import assert from "node:assert/strict";
import { medbookStatus, medbookReminder } from "./medbook-status.ts";

const today = "2026-12-20";

test("статус: нет, просрочена, истекает, в порядке, не требуется", () => {
  const card = (state: "missing" | "present", validUntil: string | null, required: boolean | null = true) =>
    ({ required, state, validUntil });
  assert.equal(medbookStatus(null, today, card("missing", null))?.kind, "missing");
  assert.equal(medbookStatus(null, today, card("present", "2026-12-19"))?.kind, "expired");
  assert.equal(medbookStatus(null, today, card("present", "2026-12-24"))?.kind, "soon");
  assert.equal(medbookStatus("2026-12-19", today, card("present", "2027-06-01")), null);
  assert.equal(medbookStatus(null, today, card("missing", null, false)), null);
  assert.equal(medbookStatus(null, today), null);
});

test("напоминание отмечает человека по Telegram ID", () => {
  const status = medbookStatus(null, today, { required: true, state: "missing", validUntil: null })!;
  const message = medbookReminder(status, "Гамлет <Г>", "12345");
  assert.equal(
    message.html,
    '🩺 <a href="tg://user?id=12345">Гамлет &lt;Г&gt;</a>, напоминаем про медкнижку: её пока нет. Принесите, пожалуйста.',
  );
  assert.equal(message.text, "🩺 Гамлет <Г>, напоминаем про медкнижку: её пока нет. Принесите, пожалуйста.");
});

test("без Telegram ID — имя текстом; сроки с датой", () => {
  const expired = medbookStatus("2026-12-01", today)!;
  assert.equal(
    medbookReminder(expired, "Руслан", null).html,
    "🩺 <b>Руслан</b>, напоминаем про медкнижку: срок действия истёк 01.12.2026. Продлите, пожалуйста.",
  );
  const soon = medbookStatus("2026-12-24", today)!;
  assert.match(medbookReminder(soon, "Руслан", "abc").text, /действует до 24\.12\.2026\. Продлите заранее/);
});
