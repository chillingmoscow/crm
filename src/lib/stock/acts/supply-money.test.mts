import assert from "node:assert/strict";
import test from "node:test";
import { formatCents, parseMoneyCents, supplyTotals, unitPriceText, vatCents, vatLabel } from "./supply-money.ts";

test("сумма читается как в бумаге", () => {
  assert.equal(parseMoneyCents("1 234,50"), 123450);
  assert.equal(parseMoneyCents("1\u00a0234.5"), 123450);
  assert.equal(parseMoneyCents("0"), 0);
  assert.equal(parseMoneyCents("12,"), 1200);
  assert.equal(parseMoneyCents("100 ₽"), 10000);
  for (const bad of ["", "12,345", "-1", "1,2,3", "abc", "1.234,50"]) assert.equal(parseMoneyCents(bad), null, bad);
});

test("НДС — внутри суммы", () => {
  assert.equal(vatCents(12640, 10), 1149);
  assert.equal(vatCents(10000, 22), 1803);
  assert.equal(vatCents(10000, 0), 0);
  assert.deepEqual(supplyTotals([{ amountCents: 12640, vatRate: 10 }, { amountCents: 10000, vatRate: 22 }]), {
    amountCents: 22640,
    vatCents: 2952,
  });
});

test("подписи", () => {
  assert.equal(vatLabel(0), "Без НДС");
  assert.equal(vatLabel(22), "22 %");
  assert.equal(formatCents(5).replace(/\u00a0/g, " "), "0,05 ₽");
  assert.equal(unitPriceText(12640, 2, "кг")?.replace(/\u00a0/g, " "), "63,20 ₽ за кг");
  assert.equal(unitPriceText(12640, null, "кг"), null);
  assert.equal(unitPriceText(12640, 0, "кг"), null);
});
