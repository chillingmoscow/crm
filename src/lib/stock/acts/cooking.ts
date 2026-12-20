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
