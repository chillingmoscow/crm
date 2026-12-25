// Позиции чека, исключённые из оплаты труда (миграция 546). Чистые функции:
// зарплата и допродажи берут исключения отсюда, оборот смены они не меняют.

export type ExcludedItem = { product_id: number; kind?: string | null; quantity: number };
export type SalesExclusion = {
  order_id: number;
  amount: number | string;
  part: "bar" | "hookah";
  items: ExcludedItem[];
};
/** Сколько рублей снято с каждой базы процента. */
export type ExcludedBasis = { turnover: number; bar: number; hookah: number };

const money = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function excludedBasis(rows: Pick<SalesExclusion, "amount" | "part">[]): ExcludedBasis {
  let bar = 0,
    hookah = 0;
  for (const r of rows) {
    if (r.part === "hookah") hookah += Number(r.amount);
    else bar += Number(r.amount);
  }
  return { turnover: money(bar + hookah), bar: money(bar), hookah: money(hookah) };
}

/** Показатели для процента с продаж: чаевые и сам оборот смены не трогаются. */
export function payrollMetrics(
  metrics: Record<string, number | null>,
  excluded: ExcludedBasis,
): Record<string, number | null> {
  const next = { ...metrics };
  for (const k of ["turnover", "bar", "hookah"] as const) {
    const value = next[k];
    if (typeof value === "number") next[k] = Math.max(0, money(value - excluded[k]));
  }
  return next;
}
