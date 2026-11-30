import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeMyUpsells } from "./my-upsells.ts";

test("дни по возрастанию, итог — сумма известных с округлением до копеек", () => {
  const s = summarizeMyUpsells([
    { business_date: "2031-01-07", amount: 49.9, known: true },
    { business_date: "2031-01-03", amount: 150.1, known: true },
  ]);
  assert.deepEqual(s.days.map((d) => d.date), ["2031-01-03", "2031-01-07"]);
  assert.equal(s.total, 200);
  assert.equal(s.unknownDays, 0);
});

test("непосчитанный день — сумма null, в итог не входит, нулём не становится", () => {
  const s = summarizeMyUpsells([
    { business_date: "2031-01-03", amount: 100, known: true },
    { business_date: "2031-01-05", amount: null, known: false },
  ]);
  assert.deepEqual(s.days, [
    { date: "2031-01-03", amount: 100 },
    { date: "2031-01-05", amount: null },
  ]);
  assert.equal(s.total, 100);
  assert.equal(s.unknownDays, 1);
});

test("суммы из базы строками (numeric) тоже считаются", () => {
  const s = summarizeMyUpsells([{ business_date: "2031-01-03", amount: "12.35" as unknown as number, known: true }]);
  assert.equal(s.total, 12.35);
  assert.deepEqual(s.days, [{ date: "2031-01-03", amount: 12.35 }]);
});

test("пустой месяц", () => {
  assert.deepEqual(summarizeMyUpsells([]), { days: [], total: 0, unknownDays: 0 });
});
