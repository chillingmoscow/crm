/** Расход по техкарте для акта приготовления (формула проверена на актах Quick Resto, 20.12.2026). */

export type RouteCardRow = {
  componentId: number;
  componentClassName: string;
  name: string;
  unitName: string | null;
  /** `cardProductQty` — расход на одну «упаковку» выхода. */
  qty: number;
  /** `storeProductVersion.pack` (не `storeProduct.pack`). */
  pack: number;
  /** Остаток в единицах товара. */
  storeQuantity: number | null;
  component: unknown;
};

export type CookingComponent = {
  componentId: number;
  name: string;
  unitName: string | null;
  quantity: number;
  storeQuantity: number | null;
};

/**
 * До 5 знаков, как считает Quick Resto; половина — от нуля. Шум плавающей точки не сдвигает
 * половину (0,000015 × 10⁵ = 1,4999… → 0,00002), а остаток вроде 0,3 − 0,300001 даёт 0, не −0.
 * Одно правило для расхода, остатков, нехватки и показа.
 */
export function round5(n: number): number {
  const scaled = Number((Math.abs(n) * 1e5).toPrecision(12));
  return (Math.sign(n) * Math.round(scaled)) / 1e5 || 0;
}

/**
 * Расход на выход `output`: Σ `qty × output / pack` по одинаковым компонентам,
 * округление до 5 знаков (как у Quick Resto). `ratio` не входит.
 */
export function cookingComponents(rows: RouteCardRow[], output: number): CookingComponent[] {
  const byId = new Map<number, CookingComponent>();
  for (const row of rows) {
    if (!(row.pack > 0)) throw new Error("Техкарта в Quick Resto заполнена неверно");
    const part = (row.qty * output) / row.pack;
    const prev = byId.get(row.componentId);
    if (prev) prev.quantity += part;
    else {
      byId.set(row.componentId, {
        componentId: row.componentId,
        name: row.name,
        unitName: row.unitName,
        quantity: part,
        storeQuantity: row.storeQuantity,
      });
    }
  }
  return [...byId.values()].map((c) => ({ ...c, quantity: round5(c.quantity) }));
}

/**
 * Остаток компонента в `routecard/select` — в килограммах, а расход — в единицах товара: у сиропа
 * с весом литра 0,9 кг «0,50986» — это 0,56651 л (сверено с карточкой товара 21.12.2026).
 */
const inUnits = (kg: number | null, ratio: number | null) => (kg !== null && ratio !== null && ratio > 0 ? round5(kg / ratio) : kg);

const BAD_CARD = "Техкарта в Quick Resto заполнена неверно";

/** Строки `routecard/select` (уже без обёртки `{object}`) → строки техкарты. `pack` — из `storeProductVersion`. */
export function parseRouteCardRows(rows: unknown[]): RouteCardRow[] {
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const rec = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : null);
  return rows.map((raw) => {
    const row = rec(raw);
    const card = rec(row?.cardProduct);
    const componentId = num(card?.id);
    const qty = num(row?.cardProductQty);
    if (!row || !card || componentId === null || qty === null) throw new Error(BAD_CARD);
    const unit = rec(card.measureUnit);
    const unitName =
      (typeof unit?.name === "string" && unit.name) ||
      (typeof unit?.title === "string" && unit.title) ||
      (typeof row.measureUnitShortName === "string" && row.measureUnitShortName) ||
      null;
    return {
      componentId,
      componentClassName: typeof card.className === "string" ? card.className : "",
      name: String(card.title ?? card.name ?? ""),
      unitName,
      qty,
      pack: num(rec(row.storeProductVersion)?.pack) ?? 0,
      storeQuantity: inUnits(num(row.storeQuantity), num(row.cardProductEffectiveRatio)),
      component: card,
    };
  });
}

/** Строка расхода акта приготовления в Quick Resto (`items.cooking.components/select`). */
export type CookingDocComponent = {
  componentId: number;
  name: string;
  /** Единица расхода (`measureUnitName`, иначе `measureUnit.title`/`name`); null — не указана. */
  unitName: string | null;
  quantity: number;
  storeQuantity: number | null;
};

/**
 * Строки `items.cooking.components/select` (без обёртки `{object}`) → расход акта.
 * Компонент — `product.id`, название — `productName` (иначе `product.title`), расход —
 * `actualAmount`, остаток на дату акта — `storeQuantity`. Строка без компонента или без
 * расхода — ошибка: молча потерять её значит провести акт без проверки нехватки.
 */
export function parseCookingComponentRows(rows: unknown[]): CookingDocComponent[] {
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const rec = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : null);
  return rows.map((raw) => {
    const row = rec(raw);
    const product = rec(row?.product);
    const componentId = num(product?.id);
    const quantity = num(row?.actualAmount);
    if (!row || componentId === null || quantity === null)
      throw new Error("Quick Resto вернул расход акта приготовления без позиции — попробуйте ещё раз");
    const name =
      (typeof row.productName === "string" && row.productName) ||
      (typeof product?.title === "string" && product.title) ||
      (typeof product?.name === "string" && product.name) ||
      `Позиция ${componentId}`;
    const unit = rec(row.measureUnit);
    const unitName =
      (typeof row.measureUnitName === "string" && row.measureUnitName) ||
      (typeof unit?.title === "string" && unit.title) ||
      (typeof unit?.name === "string" && unit.name) ||
      null;
    return { componentId, name, unitName, quantity, storeQuantity: num(row.storeQuantity) };
  });
}

/**
 * Расход для `QrDoc.components`: строка, которую не удалось разобрать, не должна ломать
 * каждое чтение акта (отправку, сверку, отмену проведения) — тогда `null`, и проведение
 * отказывает «не удалось проверить состав».
 */
export function cookingDocComponents(rows: unknown[]): CookingDocComponent[] | null {
  try {
    return parseCookingComponentRows(rows);
  } catch {
    return null;
  }
}
