import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRouteCardRows, parseCookingComponentRows, cookingDocComponents, cookingComponents, round5, type RouteCardRow } from "./cooking.ts";

const row = (over: Partial<RouteCardRow>): RouteCardRow => ({
  componentId: 90,
  componentClassName: "SingleProduct",
  name: "Сахар / Песок",
  unitName: "кг",
  qty: 0.7,
  pack: 0.9,
  storeQuantity: 2.79975,
  component: {},
  ...over,
});

test("сироп ПР799: выход 0,01", () => {
  const out = cookingComponents(
    [row({}), row({ componentId: 2638, name: "Вода из фильтра", unitName: "л", qty: 0.6, storeQuantity: null })],
    0.01,
  );
  assert.deepEqual(
    out.map((c) => [c.componentId, c.quantity]),
    [[90, 0.00778], [2638, 0.00667]],
  );
});

test("одинаковые компоненты суммируются", () => {
  const out = cookingComponents([row({ qty: 1, pack: 1 }), row({ qty: 2, pack: 1 })], 2);
  assert.equal(out.length, 1);
  assert.equal(out[0].quantity, 6);
});

test("пустая техкарта", () => {
  assert.deepEqual(cookingComponents([], 1), []);
});

test("pack 0 — ошибка", () => {
  assert.throws(() => cookingComponents([row({ pack: 0 })], 1), /заполнена неверно/);
});

const sugar = {
  cardProduct: { id: 90, className: "SingleProduct", title: "Сахар / Песок", measureUnit: { id: 2, name: "кг" } },
  cardProductQty: 0.7,
  storeQuantity: 2.79975,
  storeProduct: { id: 1231, pack: 1 },
  storeProductVersion: { id: 452, pack: 0.9 },
};

test("разбор техкарты: pack из версии, не из storeProduct", () => {
  const water = { ...sugar, cardProduct: { id: 2638, title: "Вода из фильтра", measureUnit: { name: "л" } }, cardProductQty: 0.6 };
  const [a, b] = parseRouteCardRows([sugar, water]);
  assert.equal(a.pack, 0.9);
  assert.equal(a.qty, 0.7);
  assert.equal(a.name, "Сахар / Песок");
  assert.equal(a.unitName, "кг");
  assert.equal(b.qty, 0.6);
  assert.equal(b.unitName, "л");
});

test("разбор техкарты: строка без компонента или количества — ошибка", () => {
  assert.throws(() => parseRouteCardRows([{ ...sugar, cardProduct: null }]), /заполнена неверно/);
  assert.throws(() => parseRouteCardRows([{ ...sugar, cardProductQty: undefined }]), /заполнена неверно/);
});

test("расход акта приготовления: компонент, название, расход и остаток на дату акта", () => {
  const rows = [
    {
      className: "ru.edgex.quickresto.modules.warehouse.documents.items.cooking.components.CookingItemComponent",
      id: 0,
      product: { className: "x.SingleProduct", id: 90, title: "Сахар / Песок" },
      productName: "Сахар / Песок",
      actualAmount: 0.00778,
      storeQuantity: 2.79975,
    },
    { id: 0, product: { id: 2638, title: "Вода из фильтра" }, actualAmount: 0.00667 },
  ];
  assert.deepEqual(parseCookingComponentRows(rows), [
    { componentId: 90, name: "Сахар / Песок", unitName: null, quantity: 0.00778, storeQuantity: 2.79975 },
    { componentId: 2638, name: "Вода из фильтра", unitName: null, quantity: 0.00667, storeQuantity: null },
  ]);
  assert.deepEqual(parseCookingComponentRows([]), []);
  assert.throws(() => parseCookingComponentRows([{ actualAmount: 1 }]), /без позиции/);
});

test("расход для чтения акта: неразобранная строка — null, а не ошибка", () => {
  assert.equal(cookingDocComponents([{ actualAmount: 1 }]), null);
  assert.deepEqual(cookingDocComponents([{ product: { id: 90, title: "Сахар" }, actualAmount: 0.1 }]), [
    { componentId: 90, name: "Сахар", unitName: null, quantity: 0.1, storeQuantity: null },
  ]);
});

test("единица расхода: measureUnitName, иначе measureUnit.title", () => {
  const out = parseCookingComponentRows([
    { product: { id: 1, title: "A" }, actualAmount: 1, measureUnitName: "кг", measureUnit: { id: 2, title: "г" } },
    { product: { id: 2, title: "B" }, actualAmount: 1, measureUnit: { id: 3, title: "л" } },
  ]);
  assert.deepEqual(out.map((c) => c.unitName), ["кг", "л"]);
});

test("финальное ревью II п. 13: одинаковые компоненты при pack ≠ 1 — сначала сумма, потом округление", () => {
  // Каждая строка даёт 0,000004 (до 5 знаков — 0), вместе — 0,000008 → 0,00001.
  const out = cookingComponents([row({ qty: 0.0036, pack: 0.9 }), row({ qty: 0.0036, pack: 0.9 })], 0.001);
  assert.equal(out.length, 1);
  assert.equal(out[0].quantity, 0.00001);
  // Две строки одного компонента при pack 0,9: 0,7 и 0,2 на выход 0,35 → (0,7 + 0,2) × 0,35 / 0,9 = 0,35.
  assert.equal(cookingComponents([row({ qty: 0.7, pack: 0.9 }), row({ qty: 0.2, pack: 0.9 })], 0.35)[0].quantity, 0.35);
});

test("round5: до 5 знаков, половина от нуля, без −0 и без шума плавающей точки", () => {
  assert.equal(round5(0.000015), 0.00002); // 0.000015 × 1e5 = 1.4999999999999998
  assert.equal(round5(0.123454), 0.12345);
  assert.equal(round5(0.123455), 0.12346);
  assert.equal(round5(-0.000015), -0.00002);
  assert.ok(Object.is(round5(-0.000001), 0), "−0 не возвращается");
  assert.equal(round5(0.3 - 0.300001), 0);
  assert.equal(round5(2.79975), 2.79975);
  assert.equal(round5(0), 0);
});
