import assert from "node:assert/strict";
import { test } from "node:test";
import { bankDayStatus, bankHealth } from "./health.ts";

const NOW = new Date("2026-12-23T12:00:00Z");
const ago = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString();
const ok = { provider: "sber" as const, status: "active" as const, error_kind: null, failing_since: null, completed_at: ago(0.2), last_synced_at: ago(0.2), secret_expires_on: "2027-01-30", certificate_expires_on: "2027-10-30", verified_at: ago(500) };
// Число от слова отделяет неразрывный пробел — в ожиданиях обычный.
const h = (patch: object, problems = 0) => {
  const r = bankHealth({ ...ok, ...patch }, problems, NOW);
  return { ...r, alert: r.alert && { ...r.alert, text: r.alert.text.replaceAll("\u00a0", " ") } };
};

test("работает и молчит", () => { assert.deepEqual(h({}), { label: "Работает", tone: "success", alert: null }); });
test("нет доступа — сразу, временный сбой — только через три часа", () => {
  assert.equal(h({ status: "error", error_kind: "access", failing_since: ago(0.1) }).alert?.urgent, true);
  assert.equal(h({ status: "error", error_kind: "temporary", failing_since: ago(2) }).alert, null);
  assert.equal(h({ status: "error", error_kind: "temporary", failing_since: ago(4) }).label, "Не обновляется");
});
test("свежий сбой: на главную рано, но и «Работает» не пишем", () => {
  assert.deepEqual(h({ status: "error", error_kind: "data", failing_since: ago(1) }), { label: "Сбой загрузки", tone: "warning", alert: null });
  assert.deepEqual(h({ status: "error", error_kind: "temporary", failing_since: ago(1) }), { label: "Ждём ответа банка", tone: "neutral", alert: null });
  // Сбой не прячет расхождение и срок ключей.
  assert.match(h({ status: "error", error_kind: "data", failing_since: ago(1) }, 2).alert!.text, /не сходятся/);
});
test("обработчик встал без единой ошибки — тоже видно", () => {
  assert.equal(h({ completed_at: ago(4), last_synced_at: ago(4) }).label, "Не обновляется");
});
test("история ещё грузится", () => { assert.deepEqual(h({ completed_at: null }), { label: "Загружается история", tone: "neutral", alert: null }); });
test("сроки ключей", () => {
  assert.equal(h({ secret_expires_on: "2026-12-31" }).alert, null);
  assert.deepEqual(h({ secret_expires_on: "2026-12-28" }).alert, { text: "Сбер: Client secret не обновился сам и действует ещё 5 дней", urgent: false });
  assert.deepEqual(h({ secret_expires_on: "2026-12-23" }).alert, { text: "Сбер: Client secret не обновился сам и действует последний день", urgent: true });
  assert.deepEqual(h({ secret_expires_on: "2026-12-20" }).alert, { text: "Сбер: истёк Client secret", urgent: true });
  // Срок введённого секрета неизвестен до первой смены: двое суток ждём молча.
  assert.equal(h({ secret_expires_on: null, verified_at: ago(20) }).alert, null);
  assert.match(h({ secret_expires_on: null }).alert!.text, /не обновился сам, проверьте/);
  assert.equal(h({ certificate_expires_on: "2027-01-10" }).alert?.text, "Сбер: сертификат действует ещё 18 дней");
  assert.equal(h({ provider: "tbank", secret_expires_on: null, certificate_expires_on: null }).label, "Работает");
});
test("расхождение важнее далёкого срока, но не истёкшего ключа", () => {
  assert.equal(h({ secret_expires_on: "2026-12-28" }, 2).alert?.text, "Сбер: 2 дня не сходятся с выпиской банка");
  assert.equal(h({ secret_expires_on: "2026-12-20" }, 2).label, "Срок ключей");
});
test("пауза молчит, непроверенная замена ключей — нет", () => {
  assert.equal(h({ status: "paused", error_kind: "access", failing_since: ago(99) }).alert, null);
  assert.equal(h({ status: "unverified", last_synced_at: null, completed_at: null }).alert, null);
  assert.equal(h({ status: "unverified" }).alert?.urgent, true);
});
test("день сходится, только если банк назвал все цифры", () => {
  const day = { problem: null, final: true, bank_opening: 1, bank_closing: 1, bank_income: 0, bank_expense: 0 };
  assert.equal(bankDayStatus(day).label, "Сходится");
  assert.equal(bankDayStatus({ ...day, bank_income: null }).label, "Не проверено");
  assert.equal(bankDayStatus({ ...day, final: false }).label, "День идёт");
  assert.equal(bankDayStatus({ ...day, final: false, problem: "turnover" }).label, "Не сходится");
});
