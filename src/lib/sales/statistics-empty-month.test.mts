import test from "node:test";
import assert from "node:assert/strict";
import {
  MISSING_AVERAGE_MESSAGE,
  averageForMonthWithoutSales,
  isMissingAverageError,
} from "./statistics-empty-month.ts";

test("ошибку «нет единого показателя среднего чека» узнают", () => {
  assert.equal(isMissingAverageError(new Error(MISSING_AVERAGE_MESSAGE)), true);
});

test("другие сбои разбора не принимают за отсутствие среднего чека", () => {
  assert.equal(isMissingAverageError(new Error("Quick Resto не вернул показатель «Средний чек»")), false);
  assert.equal(isMissingAverageError(new Error("Проверьте рабочий период отчёта")), false);
  assert.equal(isMissingAverageError("строка"), false);
});

const ready = (kind: string, metrics: Record<string, number>) => ({ kind, state: "ready", metrics });

test("месяц без продаж: алкоголь, выручка и число постоянных гостей — нули", () => {
  assert.deepEqual(
    averageForMonthWithoutSales([
      ready("alcohol", { revenue: 0 }),
      ready("regular_guests", { revenue: 0, guests: 0 }),
    ]),
    { average: 0 },
  );
});

test("есть хоть одна продажа — среднего чека не выдумываем", () => {
  assert.equal(
    averageForMonthWithoutSales([
      ready("alcohol", { revenue: 10840 }),
      ready("regular_guests", { revenue: 0, guests: 0 }),
    ]),
    null,
  );
  assert.equal(
    averageForMonthWithoutSales([
      ready("alcohol", { revenue: 0 }),
      ready("regular_guests", { revenue: 1200, guests: 1 }),
    ]),
    null,
  );
});

test("соседний отчёт ещё не готов или с ошибкой — решения нет", () => {
  assert.equal(averageForMonthWithoutSales([ready("alcohol", { revenue: 0 })]), null);
  assert.equal(
    averageForMonthWithoutSales([
      ready("alcohol", { revenue: 0 }),
      { kind: "regular_guests", state: "error", metrics: null },
    ]),
    null,
  );
  assert.equal(
    averageForMonthWithoutSales([
      ready("alcohol", { revenue: 0 }),
      { kind: "regular_guests", state: "pending", metrics: { revenue: 0, guests: 0 } },
    ]),
    null,
  );
  assert.equal(averageForMonthWithoutSales([]), null);
});
