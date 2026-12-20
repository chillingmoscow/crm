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

const fines = { missing: 3000, expiry: 3000 };
// toLocaleString ставит неразрывный пробел между тысячами.
const plain = (value: string) => value.replace(/\u00a0/g, " ");

test("напоминание: на «ты», со штрафом, упоминание по Telegram ID", () => {
  const status = medbookStatus(null, today, { required: true, state: "missing", validUntil: null })!;
  const message = medbookReminder(status, "Гамлет <Г>", "12345", fines);
  assert.equal(
    plain(message.html),
    '🩺 <a href="tg://user?id=12345">Гамлет &lt;Г&gt;</a>, напоминаем: тебе нужно принести медкнижку. За её отсутствие штраф 3 000 ₽.',
  );
  assert.equal(
    plain(message.text),
    "🩺 Гамлет <Г>, напоминаем: тебе нужно принести медкнижку. За её отсутствие штраф 3 000 ₽.",
  );
});

test("без Telegram ID — имя текстом; сроки с датой", () => {
  const expired = medbookStatus("2026-12-01", today)!;
  assert.equal(
    plain(medbookReminder(expired, "Руслан", null, fines).html),
    "🩺 <b>Руслан</b>, напоминаем: твоя медкнижка просрочена, срок истёк 01.12.2026. Обнови её. За просроченную медкнижку штраф 3 000 ₽.",
  );
  const soon = medbookStatus("2026-12-24", today)!;
  assert.equal(
    plain(medbookReminder(soon, "Руслан", "abc", fines).text),
    "🩺 Руслан, напоминаем: твоя медкнижка действует до 24.12.2026. Обнови её заранее. За просроченную медкнижку штраф 3 000 ₽.",
  );
});

test("штраф выключен — в тексте его нет", () => {
  const off = { missing: null, expiry: null };
  const missing = medbookStatus(null, today, { required: true, state: "missing", validUntil: null })!;
  assert.equal(medbookReminder(missing, "Руслан", null, off).text, "🩺 Руслан, напоминаем: тебе нужно принести медкнижку.");
  const soon = medbookStatus("2026-12-24", today)!;
  assert.doesNotMatch(medbookReminder(soon, "Руслан", null, off).text, /штраф/);
});
