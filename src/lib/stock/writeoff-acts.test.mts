import assert from "node:assert/strict";
import { test } from "node:test";

import type { StockActCard } from "./acts/card.ts";
import { actsViewOptions, actsViewRows, lineAmounts, mergeActs, writeoffNumber } from "./writeoff-acts.ts";
import type { WriteoffRow } from "./writeoff-view.ts";

const row = (name: string, over: Partial<WriteoffRow> = {}): WriteoffRow => ({
  id: name, date: "2026-12-20", name, operator: null, status: "Черновик",
  reason: "Бой посуды", store: "Основной", quantity: null, total: 100, issues: [], pool: "Вся команда",
  poolState: "assigned", native: { missing_at: null } as WriteoffRow["native"], ...over,
});
const act = (id: string, over: Partial<StockActCard> = {}): StockActCard => ({
  id, kind: "writeoff", status: "pending", revision: 1, author: { id: "anna", name: "Анна", avatarUrl: null },
  occurredAt: "2026-12-20T21:30:00+00:00", comment: null,
  lines: [{ name: "Молоко" }, { name: "Сироп" }, { name: "Мята" }] as StockActCard["lines"], reason: "Порча", reasonExternalId: 9,
  photos: [], payerHint: { pool: null, key: null }, payer: null, qrNumbers: [], lastError: null, rejectReason: null, ...over,
});
const label = () => "Вся команда";

test("номер акта для показа: знак номера, два документа, без номера", () => {
  assert.equal(writeoffNumber("АС3310"), "№\u00a0АС3310");
  assert.equal(writeoffNumber("АС3310, АС3311"), "№\u00a0АС3310, №\u00a0АС3311");
  assert.equal(writeoffNumber("№123"), "№\u00a0123");
  assert.equal(writeoffNumber("Без номера"), "без номера");
});

const merge = (rows: WriteoffRow[], acts: StockActCard[]) => mergeActs(rows, acts, label, "Europe/Moscow");

test("акт Sheerly находит свой документ по номеру и не задваивается", () => {
  const got = merge([row("АС1"), row("АС2", { status: "Проведён" })], [act("a", { qrNumbers: ["АС1"] })]);
  assert.equal(got.length, 2);
  const own = got.find((r) => r.name === "АС1")!;
  assert.equal(own.act?.id, "a");
  assert.equal(own.status, "Ждёт проведения");
  assert.equal(own.total, 100);
  assert.equal(got.find((r) => r.name === "АС2")!.act, undefined);
});

test("акт, которого в журнале ещё нет, показывается своей строкой: дата по поясу заведения", () => {
  const [own] = merge([], [act("a", { payer: { pool: "shared", key: null } })]);
  assert.equal(own.name, "Без номера");
  assert.equal(own.date, "2026-12-21");
  assert.equal(own.reason, "Порча");
  assert.equal(own.pool, "Вся команда");
  assert.equal(own.native, null);
  assert.equal(own.total, null);
});

test("только что проведённый акт — «Проведён», даже если журнал ещё помнит черновик", () => {
  const [own] = merge([row("АС1")], [act("a", { status: "posted", qrNumbers: ["АС1"] })]);
  assert.equal(own.status, "Проведён");
});

const gone = (name: string, id: string) =>
  row(name, { id, status: "Удалён в Quick Resto", native: { missing_at: "2026-12-21" } as WriteoffRow["native"] });

test("документа больше нет в Quick Resto — строки в списке нет", () => {
  assert.deepEqual(merge([gone("АС1", "old"), row("АС2")], []).map((r) => r.id), ["АС2"]);
});

test("правка пересоздала черновик с тем же номером — остаётся живая строка с актом", () => {
  const got = merge([gone("АС1", "old"), row("АС1", { id: "new" })], [act("a", { qrNumbers: ["АС1"] })]);
  assert.deepEqual(got.map((r) => [r.id, r.act?.id]), [["new", "a"]]);
  // Новый черновик журнал ещё не прочитал: акт стоит своей строкой.
  const [own] = merge([gone("АС1", "old")], [act("a", { qrNumbers: ["АС1"] })]);
  assert.equal(own.id, "act:a");
});

test("проведённый документ удалили в Quick Resto — акта Sheerly в списке тоже нет", () => {
  const deleted = gone("АС1", "old");
  deleted.native = { missing_at: "2026-12-21", payload: { processed: true } } as WriteoffRow["native"];
  assert.deepEqual(merge([deleted], [act("a", { status: "posted", qrNumbers: ["АС1"] })]), []);
  // Проведение отменили и акт исправили: он снова ждёт и виден.
  assert.equal(merge([deleted], [act("a", { qrNumbers: ["АС1"] })]).length, 1);
});

test("дату перенесли в другой месяц — акт стоит в новом, прежняя строка без него", () => {
  const got = merge([row("АС1", { date: "2026-11-28" })], [act("a", { qrNumbers: ["АС1"] })]);
  assert.deepEqual(got.map((r) => [r.date, r.act?.id]), [["2026-12-21", "a"], ["2026-11-28", undefined]]);
  // Внутри месяца строка одна, дата — из акта.
  const [same] = merge([row("АС1", { date: "2026-12-02" })], [act("a", { qrNumbers: ["АС1"] })]);
  assert.equal(same.date, "2026-12-21");
});

test("быстрые фильтры: все, ждут проведения, мои", () => {
  const rows = merge([row("АС9", { status: "Проведён" })], [
    act("a", { qrNumbers: ["АС1"] }),
    act("b", { status: "posting", author: { id: "petr", name: "Пётр", avatarUrl: null } }),
    act("c", { status: "rejected" }),
    act("d", { status: "posted" }),
  ]);
  const ids = (v: "all" | "pending" | "mine") => actsViewRows(rows, v, "anna").map((r) => r.act?.id ?? r.id).sort();
  assert.deepEqual(ids("all"), ["a", "b", "d", "АС9"]);
  assert.deepEqual(ids("pending"), ["a", "b"]);
  assert.deepEqual(ids("mine"), ["a", "c", "d"]);
  assert.deepEqual(actsViewRows(rows, "mine", null), []);
});

test("фильтр «Акты»: варианты по правам, ноль не пишем", () => {
  assert.deepEqual(
    actsViewOptions({ canPost: true, canCreate: true, pending: 2, mine: 0 }).map((o) => o.label),
    ["Все акты", "Ждут проведения · 2", "Мои акты"],
  );
  assert.deepEqual(actsViewOptions({ canPost: false, canCreate: true, pending: 2, mine: 1 }).map((o) => o.value), ["", "mine"]);
});

test("суммы позиций сходятся с суммой акта, если разница — доли копейки", () => {
  const amounts = (total: number | null, list: (number | null)[]) => lineAmounts(total, list.map((amount) => ({ amount }))).map((l) => l.amount);
  assert.equal(amounts(64.22664, [64.22435])[0]!.toFixed(2), "64.23");
  const [small, big] = amounts(30.01, [10, 20]);
  assert.equal(small, 10);
  assert.ok(Math.abs(big! - 20.01) < 1e-9);
  // Настоящее расхождение и неизвестную сумму показываем как есть.
  assert.deepEqual(amounts(64.23, [81.07]), [81.07]);
  assert.deepEqual(amounts(64.23, [null, 1]), [null, 1]);
  assert.deepEqual(amounts(null, [1]), [1]);
});
