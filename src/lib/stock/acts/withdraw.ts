/**
 * Что списание снимет со склада: сам товар или продукты по техкарте. Решает «Метод списания»
 * (`routeWithdrawType`) блюда, полуфабриката или модификатора в Quick Resto — свой у каждой
 * позиции; у ингредиента метода нет, он списывается сам.
 *
 * Публичный `list` метода не отдаёт, поэтому в каталоге Sheerly его нет: читаем карточку товара.
 * В строке техкарты у компонента метод тоже есть, но ненастоящий (всегда `BYROUTING`).
 *
 * Без импортов из `@/...`: node:test импортирует файл напрямую.
 */
import { cookingComponents, parseRouteCardRows, round5, type RouteCardRow } from "./cooking.ts";
import type { ActLineRow, QrPort } from "./ports.ts";
import { productClassOf } from "./send.ts";

export type WithdrawMethod = "BYROUTING" | "BYONESELF" | "FIRST_ONESELF_THEN_BYROUTING" | "BYNULL";
const METHODS: readonly string[] = ["BYROUTING", "BYONESELF", "FIRST_ONESELF_THEN_BYROUTING", "BYNULL"];

/** Карточка товара: метод и, если он про техкарту, её строки. */
export type WithdrawProduct = {
  /** null — Quick Resto прислал незнакомый метод: что спишется, не гадаем. */
  method: WithdrawMethod | null;
  /** Остаток в единицах товара. */
  stock: number | null;
  card: RouteCardRow[];
};

export type WithdrawLine = {
  id: string;
  productExternalId: number;
  storeExternalId: number;
  name: string;
  unitName: string | null;
  quantity: number;
  /** Остаток на складе акта до проведения (строка черновика); null — Quick Resto не отдал. */
  before: number | null;
};

/** Движение по складу: сколько спишет весь акт и что останется. */
export type WithdrawMove = {
  name: string;
  unitName: string | null;
  /** Сколько спишется из-за этой строки. */
  quantity: number;
  before: number | null;
  after: number | null;
  /** Сам товар строки, а не компонент техкарты. */
  own: boolean;
};

export type WithdrawResult = {
  lineId: string;
  /**
   * `none` — метод «Не списывать»; `noCard` — метод «По тех. карте», а она пустая: списать нечего;
   * `unknown` — не удалось понять, что спишется.
   */
  kind: "moves" | "none" | "noCard" | "unknown";
  moves: WithdrawMove[];
};

const usesCard = (m: WithdrawMethod | null) => m === "BYROUTING" || m === "FIRST_ONESELF_THEN_BYROUTING";
const SEMI_PRODUCT = /\.SemiProduct$/;

/** Чтения Quick Resto. */
export type WithdrawReader = {
  product(className: string, id: number): Promise<unknown>;
  routeCard(className: string, id: number): Promise<unknown[]>;
};

/**
 * Карточки товаров строк и всего, что они тянут за собой: полуфабрикат в составе блюда сам может
 * списываться по техкарте. Каждый товар читается один раз — и круг в техкартах не страшен.
 */
export async function loadWithdrawProducts(
  roots: Array<{ className: string; id: number }>,
  reader: WithdrawReader,
): Promise<Map<number, WithdrawProduct>> {
  const products = new Map<number, WithdrawProduct>();
  const seen = new Set<number>();
  let wave = roots;
  while (wave.length > 0) {
    const fresh = wave.filter((p) => !seen.has(p.id) && seen.add(p.id));
    const next: Array<{ className: string; id: number }> = [];
    // По четыре: Quick Resto ограничивает частоту запросов.
    for (let i = 0; i < fresh.length; i += 4) {
      await Promise.all(
        fresh.slice(i, i + 4).map(async (p) => {
          const raw = (await reader.product(p.className, p.id)) as Record<string, unknown> | null;
          const type = raw?.routeWithdrawType;
          const method = typeof type === "string" && METHODS.includes(type) ? (type as WithdrawMethod) : null;
          const card = usesCard(method) ? parseRouteCardRows(await reader.routeCard(p.className, p.id)) : [];
          const stock = raw?.storeQuantity;
          products.set(p.id, { method, card, stock: typeof stock === "number" && Number.isFinite(stock) ? stock : null });
          for (const c of card)
            if (SEMI_PRODUCT.test(c.componentClassName)) next.push({ className: c.componentClassName, id: c.componentId });
        }),
      );
    }
    wave = next;
  }
  return products;
}

/**
 * Карточки блюд, полуфабрикатов и модификаторов акта. Не прочитались — их строки будут
 * `unknown`, а остатки ингредиентов посчитаются: из-за подсказки ни карточка, ни проведение
 * не ломаются.
 */
export async function madeProducts(
  port: Pick<QrPort, "readProduct" | "routeCard">,
  lines: Array<Pick<ActLineRow, "productExternalId" | "productPayload" | "productKind">>,
): Promise<Map<number, WithdrawProduct>> {
  const made = lines.flatMap((l) =>
    l.productKind === "ingredient" || l.productExternalId === null
      ? []
      : [{ id: l.productExternalId, className: productClassOf(l) }],
  );
  if (made.length === 0) return new Map();
  try {
    return await loadWithdrawProducts(
      made.map(({ id, className }) => {
        if (!className) throw new Error(`неизвестный вид товара ${id}`);
        return { id, className };
      }),
      { product: (c, id) => port.readProduct(c, id), routeCard: (c, id) => port.routeCard(c, id) },
    );
  } catch (error) {
    console.error("[stock-acts] метод списания:", error instanceof Error ? error.message : error);
    return new Map(made.map(({ id }) => [id, { method: null, stock: null, card: [] }]));
  }
}

/**
 * Что спишет каждая строка. Товара нет в `products` — ингредиент: списывается сам. Остаток общий
 * на весь акт: «станет» — остаток минус всё, что акт снимает этой позиции с этого склада, и
 * сиропа, которого хватает на одно блюдо, на два может не хватить.
 */
export function withdrawals(lines: WithdrawLine[], products: Map<number, WithdrawProduct>): WithdrawResult[] {
  type Taken = { before: number | null; spent: number };
  const store = new Map<string, Taken>();
  type Move = { key: string; name: string; unitName: string | null; quantity: number; own: boolean };

  const at = (key: string, before: number | null): Taken => {
    const known = store.get(key);
    if (known) return known;
    const taken = { before, spent: 0 };
    store.set(key, taken);
    return taken;
  };
  // Остатки самих строк — точные, со склада акта: они важнее остатка из карточки товара.
  for (const l of lines) at(`${l.storeExternalId}:${l.productExternalId}`, l.before);

  type Item = { id: number; name: string; unitName: string | null; quantity: number; before: number | null };
  /** false — понять, что спишется, не удалось. */
  const take = (storeId: number, item: Item, own: boolean, path: number[], moves: Move[]): boolean => {
    const product = products.get(item.id);
    const key = `${storeId}:${item.id}`;
    const itself = (quantity: number) => {
      at(key, item.before).spent += quantity;
      const same = moves.find((m) => m.key === key);
      if (same) same.quantity += quantity;
      else moves.push({ key, name: item.name, unitName: item.unitName, quantity, own });
    };
    if (!product || product.method === "BYONESELF") {
      itself(item.quantity);
      return true;
    }
    if (product.method === "BYNULL") return true;
    if (product.method === null || path.includes(item.id)) return false;

    let rest = item.quantity;
    if (product.method === "FIRST_ONESELF_THEN_BYROUTING") {
      const taken = at(key, item.before ?? product.stock);
      if (taken.before === null) return false;
      const ready = Math.min(rest, Math.max(0, round5(taken.before - taken.spent)));
      if (ready > 0) itself(ready);
      rest = round5(rest - ready);
      if (rest <= 0) return true;
    }
    if (product.card.length === 0) {
      // Готовых нет и готовить не из чего: сам товар уходит в минус (так у блюд с продажами).
      if (product.method === "FIRST_ONESELF_THEN_BYROUTING") itself(rest);
      return true;
    }
    return cookingComponents(product.card, rest)
      .map((c) =>
        take(
          storeId,
          {
            id: c.componentId,
            name: c.name,
            unitName: c.unitName,
            quantity: c.quantity,
            before: products.get(c.componentId)?.stock ?? c.storeQuantity,
          },
          false,
          [...path, item.id],
          moves,
        ),
      )
      .every(Boolean);
  };

  const planned = lines.map((l) => {
    const moves: Move[] = [];
    const clear = take(
      l.storeExternalId,
      { id: l.productExternalId, name: l.name, unitName: l.unitName, quantity: l.quantity, before: l.before },
      true,
      [],
      moves,
    );
    const product = products.get(l.productExternalId);
    return { lineId: l.id, clear, emptyCard: usesCard(product?.method ?? null) && product?.card.length === 0, moves };
  });

  return planned.map(({ lineId, clear, emptyCard, moves }) => ({
    lineId,
    kind: !clear ? "unknown" : moves.length > 0 ? "moves" : emptyCard ? "noCard" : "none",
    moves: !clear
      ? []
      : moves.map(({ key, ...m }) => {
          const { before, spent } = store.get(key)!;
          return {
            ...m,
            quantity: round5(m.quantity),
            before: before === null ? null : round5(before),
            after: before === null ? null : round5(before - spent),
          };
        }),
  }));
}
