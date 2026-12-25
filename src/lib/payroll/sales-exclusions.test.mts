import assert from "node:assert/strict";
import { test } from "node:test";
import { excludedBasis, payrollMetrics } from "./sales-exclusions.ts";
import { countUpsellDay } from "../sales/upsell.ts";
import type { Order, OrderDetail } from "../sales/calculate.ts";

test("бар и кальяны уменьшают свою базу, оборот — обе суммы, чаевые не меняются", () => {
  const excluded = excludedBasis([
    { amount: "46500.00", part: "bar" },
    { amount: 1000.5, part: "hookah" },
  ]);
  assert.deepEqual(excluded, { turnover: 47500.5, bar: 46500, hookah: 1000.5 });
  const source = { turnover: 473187, bar: 348091, hookah: 125096, tips_total: 30000 };
  assert.deepEqual(payrollMetrics(source, excluded), {
    turnover: 425686.5,
    bar: 301591,
    hookah: 124095.5,
    tips_total: 30000,
  });
  assert.equal(source.turnover, 473187, "исходные показатели не меняются");
});

test("нет данных — остаётся нет данных, ниже нуля база не уходит", () => {
  const m = payrollMetrics({ turnover: null, bar: 100, hookah: 0 }, { turnover: 500, bar: 500, hookah: 0 });
  assert.deepEqual(m, { turnover: null, bar: 0, hookah: 0 });
});

const order = (id: number, patch: Partial<Order> = {}): Order => ({
  id, payer_id: null, gross: 0, returned: false, deleted: false, status: "paid", ...patch,
});
const detail = (id: number, quantities: number[]): OrderDetail => ({
  id, returned: false, deleted: false, service: 0,
  lines: quantities.map((quantity) => ({ product_id: 2925, amount: 100, quantity, kind: "dish" as const })),
});
const count = (exclusions: { order_id: number; items: { product_id: number; kind?: string | null; quantity: number }[] }[], orders = [order(1), order(2)]) =>
  countUpsellDay({
    orders, details: [detail(1, [37, 6]), detail(2, [9])], staffIds: [],
    lines: [{ target: "dish", external_id: "2925", name: "Конструктор", rate: 220 }],
    catalog: { items: new Map([["dish:2925", { name: "Конструктор", group: null }]]), groups: new Map(), other: new Set() },
    settings: { tip_products: {}, deposit_products: {}, parking_product_ids: [] },
    exclusions,
  });

test("допродажи: исключённое количество снимается только в своём чеке", () => {
  const item = (quantity: number, kind = "dish") => ({ product_id: 2925, kind, quantity });
  assert.equal(count([]).bonus, 52 * 220);
  assert.equal(count([{ order_id: 1, items: [item(37)] }]).bonus, 15 * 220);
  assert.equal(count([{ order_id: 2, items: [item(100)] }]).bonus, 43 * 220, "больше пробитого не снять");
  assert.equal(count([{ order_id: 1, items: [item(37, "modifier")] }]).bonus, 52 * 220, "другой вид позиции");
  assert.equal(
    count([{ order_id: 1, items: [item(37)] }], [order(1, { returned: true }), order(2)]).bonus,
    9 * 220,
    "возвращённый чек второй раз не вычитается",
  );
});
