import assert from "node:assert/strict";
import test from "node:test";
import { drawnDays, emptyColumns, hideEmptyColumns } from "./overview-view.ts";

const month = (values: number[]) => Array.from({ length: 30 }, (_, i) => ({ value: values[i] ?? 0 }));

test("прошлый месяц рисуется целиком, нули внутри него настоящие", () => {
  assert.equal(drawnDays(month([100]), "2026-11", "2026-12-23"), 30);
  assert.equal(drawnDays(month([100]), "2026-11", undefined), 30);
});

test("текущий месяц обрывается на рабочей дате", () => {
  assert.equal(drawnDays(month([100, 200, 300]), "2026-11", "2026-11-03"), 3);
  // Сегодня начислений ещё нет: день не закончился.
  assert.equal(drawnDays(month([100, 200]), "2026-11", "2026-11-03"), 2);
  // Вчера выходной — это ноль, а не отсутствие данных.
  assert.equal(drawnDays(month([100, 0, 300]), "2026-11", "2026-11-03"), 3);
  assert.equal(drawnDays(month([]), "2026-11", "2026-11-01"), 0);
});

test("будущий месяц не рисуется", () => {
  assert.equal(drawnDays(month([]), "2027-01", "2026-12-23"), 0);
});

test("сумма на будущую дату не прячется: график идёт до неё", () => {
  // Итоги KPI отмечены 3-го, надбавка стоит последним днём месяца.
  const kpi = month([100, 200, 300]);
  kpi[29] = { value: 75000 };
  assert.equal(drawnDays(kpi, "2026-11", "2026-11-03"), 30);
  // Премия записана на 10-е заранее.
  const bonus = month([100, 200]);
  bonus[9] = { value: 500 };
  assert.equal(drawnDays(bonus, "2026-11", "2026-11-03"), 10);
  // Надбавка за следующий месяц.
  assert.equal(drawnDays(month([10000]), "2027-01", "2026-12-23"), 1);
});

test("пустой столбец — ноль у всех", () => {
  const rows = [{ a: 0, b: 0 }, { a: 5, b: 0 }];
  const value = (row: (typeof rows)[number], id: string) => row[id as "a" | "b"];
  assert.deepEqual(emptyColumns(rows, ["a", "b"], value), ["b"]);
  assert.deepEqual(emptyColumns([], ["a", "b"], value), []);
});

test("выбор человека сильнее автоматического скрытия", () => {
  const saved = { a: true, b: true, c: false };
  assert.deepEqual(hideEmptyColumns(saved, ["b", "c"], []), { a: true, b: false, c: false });
  assert.deepEqual(hideEmptyColumns(saved, ["b"], ["b"]), saved);
  assert.equal(hideEmptyColumns(saved, [], []), saved);
});
