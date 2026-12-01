import { test } from "node:test";
import assert from "node:assert/strict";
import { calculateOrdersDetailed, normalizeDetail, qrTime, type Order, type OrderDetail } from "./calculate.ts";
import type { SalesSettings } from "./types.ts";

const settings = {
  tip_products: {},
  deposit_products: {},
  parking_product_ids: [],
} as unknown as SalesSettings;

const order = (id: number, payer: number | null, extra: Partial<Order> = {}): Order => ({
  id,
  payer_id: payer,
  gross: 1000,
  returned: false,
  deleted: false,
  status: "closed",
  ...extra,
});
const detail = (id: number, amount = 1000): OrderDetail => ({
  id,
  returned: false,
  deleted: false,
  service: 0,
  lines: [{ product_id: 1, amount, quantity: 1 }],
});

test("гостевые чеки — действующие чеки без Staff", () => {
  const orders = [order(1, null), order(2, 7), order(3, null), order(4, null, { status: "cancelled" })];
  const details = [detail(1), detail(2), detail(3), detail(4)];
  const { metrics, guestChecks } = calculateOrdersDetailed(orders, details, [7], settings);
  assert.equal(metrics.checks, 3);
  assert.equal(guestChecks, 2);
  assert.equal(metrics.turnover, 2000);
  assert.equal(metrics.staff_checks, 1000);
});

const rawDetail = (product: Record<string, unknown>) => ({
  id: 9,
  orderItemList: [{ product, totalPrice: 100, amount: 1 }],
});

test("normalizeDetail: вид строки — блюдо по классу Dish", () => {
  const d = normalizeDetail(
    rawDetail({ id: 5, className: "ru.edgex.quickresto.modules.warehouse.nomenclature.dish.Dish" }),
    9,
  );
  assert.equal(d.lines[0].kind, "dish");
});

test("normalizeDetail: вид строки — модификатор по классу Modifier", () => {
  const d = normalizeDetail(
    rawDetail({ id: 5, className: "ru.edgex.quickresto.modules.warehouse.nomenclature.mods.Modifier" }),
    9,
  );
  assert.equal(d.lines[0].kind, "modifier");
});

test("normalizeDetail: вид строки — любой другой класс это other", () => {
  const d = normalizeDetail(
    rawDetail({ id: 5, className: "ru.edgex.quickresto.modules.warehouse.nomenclature.singleproduct.SingleProduct" }),
    9,
  );
  assert.equal(d.lines[0].kind, "other");
});

test("normalizeDetail: без класса поля kind нет", () => {
  const d = normalizeDetail(rawDetail({ id: 5 }), 9);
  assert.equal("kind" in d.lines[0], false);
});

test("normalizeDetail: пустой класс не даёт вида", () => {
  const d = normalizeDetail(rawDetail({ id: 5, className: "" }), 9);
  assert.equal("kind" in d.lines[0], false);
});

test("normalizeDetail: стол и время чека", () => {
  const d = normalizeDetail(
    {
      id: 9,
      orderItemList: [],
      table: { id: 7, title: "5" },
      tableOrderCreateTime: 1764612000000,
      createDate: "2025-12-01T21:10:00.000Z",
    },
    9,
  );
  assert.equal(d.table_id, 7);
  assert.equal(d.table_title, "5");
  assert.equal(d.opened_at, "2025-12-01T18:00:00.000Z");
  assert.equal(d.closed_at, "2025-12-01T21:10:00.000Z");
});

test("normalizeDetail: без стола и времени поля null", () => {
  const d = normalizeDetail({ id: 9, orderItemList: [] }, 9);
  assert.equal(d.table_id, null);
  assert.equal(d.table_title, null);
  assert.equal(d.opened_at, null);
  assert.equal(d.closed_at, null);
  assert.equal(d.service, 0);
});

test("qrTime: мусор и строка без зоны — null", () => {
  assert.equal(qrTime("abc"), null);
  assert.equal(qrTime(true), null);
  assert.equal(qrTime("2025-12-01T21:10:00"), null);
  assert.equal(qrTime(null), null);
});

test("qrTime: дата без времени и секунды — null", () => {
  assert.equal(qrTime("2025-12-01"), null);
  assert.equal(qrTime(1764612000), null);
  assert.equal(qrTime("2025-12-01T21:10:00+03:00"), "2025-12-01T18:10:00.000Z");
  // Пределы — как в private.crm_guest_check_ts: с 2010-01-01 UTC до «сейчас + 2 суток».
  const now = Date.parse("2026-12-01T00:00:00Z");
  assert.equal(qrTime("2009-12-31T23:59:59Z", now), null);
  assert.equal(qrTime("2010-01-01T00:00:00Z", now), "2010-01-01T00:00:00.000Z");
  assert.equal(qrTime("2026-12-02T23:59:00Z", now), "2026-12-02T23:59:00.000Z");
  assert.equal(qrTime("2026-12-03T00:00:01Z", now), null);
});
