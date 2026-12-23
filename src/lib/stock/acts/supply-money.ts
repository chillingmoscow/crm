/** Деньги приходной накладной: целые копейки с НДС. Общие для формы и отправки, без зависимостей. */

/** НДС внутри суммы: в бумаге и в Quick Resto цена уже с налогом (`priceIncludesVat`). */
export function vatCents(amountCents: number, rate: number): number {
  return Math.round((amountCents * rate) / (100 + rate));
}

/** «1 234,50» → 123450. Больше двух знаков, знак минус и буквы — null. */
export function parseMoneyCents(text: string): number | null {
  const value = text.replace(/[\s\u00a0\u202f]/g, "").replace(/₽$/, "").replace(",", ".");
  const match = /^(\d{1,8})(?:\.(\d{0,2}))?$/.exec(value);
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

const MONEY = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Накладную сверяют с бумагой, поэтому копейки видны всегда. */
export function formatCents(cents: number): string {
  return `${MONEY.format(cents / 100)} ₽`;
}

export function vatLabel(rate: number): string {
  return rate === 0 ? "Без НДС" : `${rate.toLocaleString("ru-RU")} %`;
}

/** Цена за единицу под полем суммы; без количества — null. */
export function unitPriceText(amountCents: number | null, quantity: number | null, unit: string | null): string | null {
  if (amountCents === null || !quantity || quantity <= 0) return null;
  return `${formatCents(Math.round(amountCents / quantity))}${unit ? ` за ${unit}` : ""}`;
}

export function supplyTotals(lines: Array<{ amountCents: number; vatRate: number }>): { amountCents: number; vatCents: number } {
  return lines.reduce(
    (sum, line) => ({
      amountCents: sum.amountCents + line.amountCents,
      vatCents: sum.vatCents + vatCents(line.amountCents, line.vatRate),
    }),
    { amountCents: 0, vatCents: 0 },
  );
}
