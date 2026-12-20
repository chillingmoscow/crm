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

const fines = { missing: true, expiry: true };
const missing = medbookStatus(null, today, { required: true, state: "missing", validUntil: null })!;

test("нет книжки: заголовок, упоминание по Telegram ID, штраф жирным", () => {
  const message = medbookReminder(missing, "Гамлет <Г>", "12345", fines);
  assert.equal(
    message.html,
    "🩺 <b>Нет медкнижки</b>\n\n" +
      '<a href="tg://user?id=12345">Гамлет &lt;Г&gt;</a>, тебе нужно принести медкнижку.\n\n' +
      "⚠️ За её отсутствие <b>полагается штраф</b>.",
  );
});

test("без Telegram ID имя жирным; у сроков своя иконка и дата", () => {
  const expired = medbookStatus("2026-12-01", today)!;
  assert.equal(
    medbookReminder(expired, "Руслан", null, fines).html,
    "🚨 <b>Медкнижка просрочена</b>\n\n<b>Руслан</b>, срок твоей медкнижки истёк <b>01.12.2026</b>. Обнови её.\n\n" +
      "⚠️ За просроченную медкнижку <b>полагается штраф</b>.",
  );
  const soon = medbookStatus("2026-12-24", today)!;
  assert.match(
    medbookReminder(soon, "Руслан", "abc", fines).html,
    /^⏳ <b>Медкнижка скоро закончится<\/b>\n\n<b>Руслан<\/b>, твоя медкнижка действует до <b>24\.12\.2026<\/b>\. Обнови её заранее\./,
  );
});

test("окно получает те же строки, что и чат", () => {
  const { lines } = medbookReminder(missing, "Руслан", "1", fines);
  assert.equal(
    lines.map((line) => line.map((part) => part.text).join("")).join("\n"),
    "🩺 Нет медкнижки\n\nРуслан, тебе нужно принести медкнижку.\n\n⚠️ За её отсутствие полагается штраф.",
  );
});

test("штраф выключен — строки о нём нет", () => {
  const off = { missing: false, expiry: false };
  assert.equal(
    medbookReminder(missing, "Руслан", null, off).html,
    "🩺 <b>Нет медкнижки</b>\n\n<b>Руслан</b>, тебе нужно принести медкнижку.",
  );
});
