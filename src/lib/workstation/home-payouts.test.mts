import { test } from "node:test";
import assert from "node:assert/strict";

import { plannedNote, payoutRows, payoutRowView, type StationPayoutRow } from "./home-payouts.ts";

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
  avatarUrl: null,
};

test("ещё не выданная системой — сумма по плану, серым, без кнопки", () => {
  const v = payoutRowView({ ...base, state: "planned", amount: 9300, issued: 0 }, "Europe/Moscow", "Будет выдано в 14:00");
  assert.deepEqual(v, { amount: 9300, kind: "planned", note: "Будет выдано в 14:00" });
});

test("выданная системой — сумма выдачи и кнопка", () => {
  assert.deepEqual(payoutRowView({ ...base, state: "partial", amount: 18400, issued: 12000 }, "Europe/Moscow", "Ещё не выдано"), {
    amount: 12000,
    kind: "ready",
    note: null,
  });
});

test("отданная на руки — «Отдано HH:MM · кто» по часам заведения", () => {
  const row = { ...base, handedOutAt: "2026-11-30T13:05:00+00:00", handedOutByName: "Аня" };
  assert.deepEqual(payoutRowView(row, "Europe/Moscow", "Ещё не выдано"), { amount: 18400, kind: "done", note: "Отдано 16:05 · Аня" });
  assert.equal(payoutRowView({ ...row, handedOutByName: null }, "Europe/Moscow", "Ещё не выдано").note, "Отдано 16:05");
});

test("ответ функции: числа из строк, мусор отбрасывается", () => {
  const rows = payoutRows([{ ...base, amount: "18400.50", issued: "100" }, null, { rowId: 5 }] as unknown);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amount, 18400.5);
  assert.equal(rows[0].issued, 100);
  assert.equal(rows[0].avatarUrl, null);
  assert.equal(payoutRows([{ ...base, avatarUrl: "https://x/a.jpg" }])[0].avatarUrl, "https://x/a.jpg");
  assert.deepEqual(payoutRows(null), []);
});

test("подпись невыданной: 14:00 обещаем только при автовыдаче и до 14:00 рабочего дня", () => {
  const tz = "Europe/Moscow";
  const day = "2026-11-30";
  // 13:59 по Москве = 10:59 UTC.
  assert.equal(plannedNote(true, new Date("2026-11-30T10:59:00Z"), tz, day), "Будет выдано в 14:00");
  assert.equal(plannedNote(true, new Date("2026-11-30T11:00:00Z"), tz, day), "Ещё не выдано");
  assert.equal(plannedNote(false, new Date("2026-11-30T07:00:00Z"), tz, day), "Ещё не выдано");
  // Ночь после рабочего дня (01:00 1 декабря, день ещё 30-е).
  assert.equal(plannedNote(true, new Date("2026-11-30T22:00:00Z"), tz, day), "Ещё не выдано");
  // Пояс заведения, а не сервера: 10:00 UTC = 17:00 в Новосибирске.
  assert.equal(plannedNote(true, new Date("2026-11-30T10:00:00Z"), "Asia/Novosibirsk", day), "Ещё не выдано");
});
