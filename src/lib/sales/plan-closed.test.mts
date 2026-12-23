import { test } from "node:test";
import assert from "node:assert/strict";
import { planClosedOn, planClosedText } from "./plan-closed.ts";

const plain = (s: string) => s.replaceAll("\u00a0", " ");
const day = (date: string, turnover: number | null, overrides: Record<string, number> = {}) => ({
  business_date: date,
  status: "complete" as const,
  calculated: turnover === null ? {} : { turnover },
  overrides,
});

test("день закрытия — первый, где накопленный оборот дошёл до плана", () => {
  // Порядок строк с сервера любой: чаще всего новые сверху.
  const days = [day("2026-12-23", 100), day("2026-12-22", 400), day("2026-12-21", 600)];
  assert.equal(planClosedOn(1000, "2026-12", days), "2026-12-22");
});

test("план не закрыт или не задан — дня нет", () => {
  assert.equal(planClosedOn(1000, "2026-12", [day("2026-12-01", 999.99)]), null);
  assert.equal(planClosedOn(0, "2026-12", [day("2026-12-01", 10)]), null);
  assert.equal(planClosedOn(1000, "2026-12", []), null);
});

test("смены чужого месяца не считаются", () => {
  const days = [day("2026-11-30", 900), day("2026-12-01", 100)];
  assert.equal(planClosedOn(1000, "2026-12", days), null);
});

test("ручное исправление оборота главнее расчётного", () => {
  const days = [day("2026-12-01", 100, { turnover: 1000 }), day("2026-12-02", 500)];
  assert.equal(planClosedOn(1000, "2026-12", days), "2026-12-01");
});

test("оборот раньше закрытия неизвестен — день не называем, позже — не мешает", () => {
  const before = [day("2026-12-01", null), day("2026-12-02", 1000)];
  assert.equal(planClosedOn(1000, "2026-12", before), null);
  const after = [day("2026-12-01", 1000), day("2026-12-02", null)];
  assert.equal(planClosedOn(1000, "2026-12", after), "2026-12-01");
});

test("дробные обороты складываются без хвостов", () => {
  const days = [day("2026-12-01", 0.1), day("2026-12-02", 0.2)];
  assert.equal(planClosedOn(0.3, "2026-12", days), "2026-12-02");
});

test("текст: склонение, последний день, день неизвестен", () => {
  assert.equal(plain(planClosedText("2026-12", "2026-12-22")), "План декабря закрыт за 9 дней до конца");
  assert.equal(plain(planClosedText("2026-12", "2026-12-30")), "План декабря закрыт за 1 день до конца");
  assert.equal(plain(planClosedText("2026-02", "2026-02-26")), "План февраля закрыт за 2 дня до конца");
  assert.equal(plain(planClosedText("2026-05", "2026-05-10")), "План мая закрыт за 21 день до конца");
  assert.equal(planClosedText("2026-11", "2026-11-30"), "План ноября закрыт в последний день месяца");
  assert.equal(planClosedText("2026-12", null), "План декабря закрыт");
});
