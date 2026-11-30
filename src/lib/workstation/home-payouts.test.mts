import { test } from "node:test";
import assert from "node:assert/strict";

import { payoutRows, payoutRowView, type StationPayoutRow } from "./home-payouts.ts";

const base: StationPayoutRow = {
  rowId: "r1",
  planId: "p1",
  employeeId: "e1",
  name: "Игорь Савин",
  amount: 18400,
  issued: 18400,
  state: "issued",
  handedOutAt: null,
  handedOutByName: null,
};

test("ещё не выданная системой — сумма по плану, серым, без кнопки", () => {
  const v = payoutRowView({ ...base, state: "planned", amount: 9300, issued: 0 }, "Europe/Moscow");
  assert.deepEqual(v, { amount: 9300, kind: "planned", note: "Будет выдано в 14:00" });
});

test("выданная системой — сумма выдачи и кнопка", () => {
  assert.deepEqual(payoutRowView({ ...base, state: "partial", amount: 18400, issued: 12000 }, "Europe/Moscow"), {
    amount: 12000,
    kind: "ready",
    note: null,
  });
});

test("отданная на руки — «Отдано HH:MM · кто» по часам заведения", () => {
  const row = { ...base, handedOutAt: "2026-11-30T13:05:00+00:00", handedOutByName: "Аня" };
  assert.deepEqual(payoutRowView(row, "Europe/Moscow"), { amount: 18400, kind: "done", note: "Отдано 16:05 · Аня" });
  assert.equal(payoutRowView({ ...row, handedOutByName: null }, "Europe/Moscow").note, "Отдано 16:05");
});

test("ответ функции: числа из строк, мусор отбрасывается", () => {
  const rows = payoutRows([{ ...base, amount: "18400.50", issued: "100" }, null, { rowId: 5 }] as unknown);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amount, 18400.5);
  assert.equal(rows[0].issued, 100);
  assert.deepEqual(payoutRows(null), []);
});
