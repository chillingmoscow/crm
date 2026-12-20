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

const round5 = (n: number) => Math.round(n * 1e5 + Number.EPSILON * Math.sign(n)) / 1e5;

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
      storeQuantity: num(row.storeQuantity),
      component: card,
    };
  });
}
