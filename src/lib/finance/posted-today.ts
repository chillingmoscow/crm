import { countRu } from "../format/plural.ts";

/** Повторяющийся платёж, проведённый сегодня. Без суммы — операция человеку не видна. */
export type PostedToday = {
  type: string;
  amount: number | null;
  currency: string | null;
};

/**
 * «Сегодня проведено: 3 повторяющихся платежа на 120 000 ₽». Доходы и расходы, как и
 * разные валюты, не складываем, а называем по отдельности. Если хоть одна сумма
 * неизвестна, пишем только число платежей. Платежей не было — null.
 */
export function postedTodayText(
  rows: PostedToday[],
  money: (amount: number, currency: string) => string,
): string | null {
  if (rows.length === 0) return null;
  const head = `Сегодня проведено: ${countRu(
    rows.length,
    "повторяющийся платёж",
    "повторяющихся платежа",
    "повторяющихся платежей",
  )}`;
  const totals = new Map<string, { type: string; currency: string; amount: number }>();
  for (const { type, amount, currency } of rows) {
    if (amount === null || currency === null) return head;
    const key = `${type}:${currency}`;
    const total = totals.get(key);
    // В копейках: дробные суммы складываются без хвостов.
    if (total) total.amount = Math.round((total.amount + amount) * 100) / 100;
    else totals.set(key, { type, currency, amount });
  }
  const parts = [...totals.values()].sort((a, b) => a.type.localeCompare(b.type));
  if (parts.length === 1) return `${head} на ${money(parts[0].amount, parts[0].currency)}`;
  const list = parts.map((p) => `${p.type === "income" ? "доходы" : "расходы"} ${money(p.amount, p.currency)}`);
  return `${head}, ${list.join(", ")}`;
}
