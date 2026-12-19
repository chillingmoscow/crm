/**
 * «На складе сейчас → станет» для карточки акта: остаток каждой позиции из черновиков
 * Quick Resto (`storeQuantity` строки — остаток на дату акта до проведения).
 *
 * «Станет» — остаток минус всё, что акт списывает этой позиции с этого склада: одна
 * позиция с разными причинами лежит в разных документах, а склад у них общий.
 *
 * Без импортов из `@/...`: node:test импортирует файл напрямую.
 */

export type StockLevelLine = {
  id: string;
  productExternalId: number | null;
  storeExternalId: number | null;
  reasonExternalId: number | null;
  quantity: number;
};

export type StockLevelDoc = {
  storeExternalId: number;
  reasonExternalId: number | null;
  items: Array<{
    product?: { id?: number } | null;
    actualAmount?: number | null;
    storeQuantity?: number | null;
  }>;
};

export type StockLevel = { lineId: string; before: number; after: number };

const EPS = 1e-6;
const round = (value: number) => Math.round(value * 1e6) / 1e6;

export function stockLevels(lines: StockLevelLine[], docs: StockLevelDoc[]): StockLevel[] {
  const total = new Map<string, number>();
  const key = (store: number | null, product: number) => `${store}:${product}`;
  for (const l of lines) {
    if (l.productExternalId === null) continue;
    const k = key(l.storeExternalId, l.productExternalId);
    total.set(k, (total.get(k) ?? 0) + l.quantity);
  }

  const before = new Map<string, number>();
  for (const doc of docs) {
    const group = lines.filter(
      (l) =>
        l.productExternalId !== null &&
        l.storeExternalId === doc.storeExternalId &&
        l.reasonExternalId === doc.reasonExternalId,
    );
    const used = new Set<string>();
    // Сначала точное совпадение товара и количества, затем — любая свободная строка товара.
    const pick = (productId: number, amount: number | null | undefined) =>
      group.find(
        (l) =>
          !used.has(l.id) &&
          l.productExternalId === productId &&
          typeof amount === "number" &&
          Math.abs(l.quantity - amount) < EPS,
      ) ?? group.find((l) => !used.has(l.id) && l.productExternalId === productId);
    for (const item of doc.items) {
      const productId = item.product && typeof item.product.id === "number" ? item.product.id : null;
      if (productId === null) continue;
      const match = pick(productId, item.actualAmount);
      if (!match) continue;
      used.add(match.id);
      if (typeof item.storeQuantity === "number" && Number.isFinite(item.storeQuantity))
        before.set(match.id, item.storeQuantity);
    }
  }

  const result: StockLevel[] = [];
  for (const l of lines) {
    const value = before.get(l.id);
    if (value === undefined || l.productExternalId === null) continue;
    const spent = total.get(key(l.storeExternalId, l.productExternalId)) ?? l.quantity;
    result.push({ lineId: l.id, before: round(value), after: round(value - spent) });
  }
  return result;
}
