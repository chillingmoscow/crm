import assert from "node:assert/strict";
import { test } from "node:test";

import { loadWithdrawProducts, withdrawals, type WithdrawLine, type WithdrawMethod, type WithdrawProduct } from "./withdraw.ts";
import type { RouteCardRow } from "./cooking.ts";

const DISH = 1, SYRUP = 2, SUGAR = 3, ICE = 4;
const row = (id: number, name: string, qty: number, storeQuantity: number | null, over: Partial<RouteCardRow> = {}): RouteCardRow => ({
  componentId: id, componentClassName: "x.SingleProduct", name, unitName: "л", qty, pack: 1, storeQuantity, component: {}, ...over,
});
const product = (method: WithdrawMethod | null, card: RouteCardRow[] = [], stock: number | null = 0): WithdrawProduct => ({ method, card, stock });
const line = (id: number, quantity: number, before: number | null, over: Partial<WithdrawLine> = {}): WithdrawLine => ({
  id: `l${id}`, productExternalId: id, storeExternalId: 1, name: `Товар ${id}`, unitName: "пц", quantity, before, ...over,
});
const syrup = [row(SYRUP, "Сироп", 0.01, 0.5)];

test("ингредиент и метод «По продукту» списываются сами", () => {
  const got = withdrawals([line(SUGAR, 2, 5), line(DISH, 3, 28)], new Map([[DISH, product("BYONESELF")]]));
  assert.deepEqual(got.map((r) => r.moves.map((m) => [m.own, m.quantity, m.before, m.after])), [[[true, 2, 5, 3]], [[true, 3, 28, 25]]]);
});

test("«По тех. карте»: остаток блюда не трогаем, даже если он есть", () => {
  const [got] = withdrawals([line(DISH, 2, 10)], new Map([[DISH, product("BYROUTING", syrup)]]));
  assert.equal(got.kind, "moves");
  assert.deepEqual(got.moves, [{ name: "Сироп", unitName: "л", quantity: 0.02, before: 0.5, after: 0.48, own: false }]);
});

test("«Сначала по продукту»: готовые, а чего не хватило — по техкарте", () => {
  const products = new Map([[DISH, product("FIRST_ONESELF_THEN_BYROUTING", syrup)]]);
  const run = (quantity: number, before: number | null) => withdrawals([line(DISH, quantity, before)], products)[0];
  assert.deepEqual(run(2, 5).moves.map((m) => [m.own, m.quantity, m.after]), [[true, 2, 3]]);
  assert.deepEqual(run(3, 1).moves.map((m) => [m.own, m.quantity, m.after]), [[true, 1, 0], [false, 0.02, 0.48]]);
  // Проверено на живом акте АС2488: готовых 0 — ушёл только сироп.
  assert.deepEqual(run(1, 0).moves.map((m) => [m.own, m.quantity]), [[false, 0.01]]);
  assert.deepEqual(run(1, -4).moves.map((m) => [m.own, m.quantity]), [[false, 0.01]]);
  assert.equal(run(1, null).kind, "unknown");
});

test("две строки одного блюда делят готовые порции, а сироп считается на весь акт", () => {
  const products = new Map([[DISH, product("FIRST_ONESELF_THEN_BYROUTING", syrup)]]);
  const got = withdrawals([line(DISH, 1, 1), line(DISH, 1, 1, { id: "b" }), line(SYRUP, 0.495, 0.5)], products);
  assert.deepEqual(got.map((r) => r.moves.map((m) => m.own)), [[true], [false], [true]]);
  // Поровну на складе 0,5: 0,01 в блюдо и 0,495 отдельной строкой — не хватает.
  assert.equal(got[1].moves[0].after, -0.005);
  assert.equal(got[2].moves[0].after, -0.005);
});

test("«Не списывать», незнакомый метод и пустая техкарта", () => {
  const kind = (p: WithdrawProduct) => withdrawals([line(DISH, 1, 0)], new Map([[DISH, p]]))[0].kind;
  assert.equal(kind(product("BYNULL")), "none");
  assert.equal(kind(product(null)), "unknown");
  assert.equal(kind(product("BYROUTING")), "noCard");
  // Готовых нет и техкарта пустая — в минус уходит само блюдо.
  const [bare] = withdrawals([line(DISH, 2, 1)], new Map([[DISH, product("FIRST_ONESELF_THEN_BYROUTING")]]));
  assert.deepEqual(bare.moves.map((m) => [m.own, m.quantity, m.before, m.after]), [[true, 2, 1, -1]]);
});

test("полуфабрикат в составе сам раскладывается по техкарте; круг в техкартах не зацикливает", () => {
  const products = new Map([
    [DISH, product("BYROUTING", [row(SYRUP, "Сироп", 0.1, 0), row(ICE, "Лёд", 1, 9, { unitName: "кг" })])],
    [SYRUP, product("BYROUTING", [row(SUGAR, "Сахар", 0.5, 3, { unitName: "кг" })])],
  ]);
  const [got] = withdrawals([line(DISH, 2, 0)], products);
  assert.deepEqual(got.moves.map((m) => [m.name, m.quantity, m.after]), [["Сахар", 0.1, 2.9], ["Лёд", 2, 7]]);
  const loop = new Map([[DISH, product("BYROUTING", [row(DISH, "Сам", 1, 0)])]]);
  assert.equal(withdrawals([line(DISH, 1, 0)], loop)[0].kind, "unknown");
});

test("чтение: техкарта — только где нужна, полуфабрикат состава читается, каждый товар — один раз", async () => {
  const calls: string[] = [];
  const cardRow = (id: number, className: string) => ({ cardProduct: { id, name: `К${id}`, className, measureUnit: { name: "л" } }, cardProductQty: 1, storeProductVersion: { pack: 1 }, storeQuantity: 4.5, cardProductEffectiveRatio: 0.9 });
  const got = await loadWithdrawProducts(
    [{ className: "a.Dish", id: DISH }, { className: "a.Dish", id: DISH }, { className: "a.Dish", id: ICE }],
    {
      product: async (_, id) => (calls.push(`p${id}`), id === ICE ? { routeWithdrawType: "BYONESELF", storeQuantity: 7 } : { routeWithdrawType: "BYROUTING", storeQuantity: 0 }),
      routeCard: async (_, id) => (calls.push(`c${id}`), id === DISH ? [cardRow(SYRUP, "a.SemiProduct"), cardRow(SUGAR, "a.SingleProduct")] : [cardRow(DISH, "a.SemiProduct")]),
    },
  );
  assert.deepEqual([...calls].sort(), ["c1", "c2", "p1", "p2", "p4"]);
  assert.equal(got.get(ICE)?.stock, 7);
  // Техкарта отдаёт остаток в килограммах — показываем в единицах товара.
  assert.equal(got.get(DISH)?.card[1].storeQuantity, 5);
});
