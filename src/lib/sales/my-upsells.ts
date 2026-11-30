// «Свои допродажи»: прибавка сотрудника за допродажи по дням месяца — из его
// начислений зарплаты (функция sales_my_upsells, миграция 454). Чистые функции.

export type MyUpsellRow = { business_date: string; amount: number | null; known: boolean };

export type MyUpsellsSummary = {
  /** Дни по возрастанию; `amount: null` — прибавка за день не посчитана. */
  days: { date: string; amount: number | null }[];
  /** Сумма посчитанных дней, до копеек. */
  total: number;
  unknownDays: number;
};

export function summarizeMyUpsells(rows: MyUpsellRow[]): MyUpsellsSummary {
  const days = [...rows]
    .sort((a, b) => a.business_date.localeCompare(b.business_date))
    .map((r) => {
      const amount = r.known && r.amount !== null && Number.isFinite(Number(r.amount)) ? Number(r.amount) : null;
      return { date: r.business_date, amount };
    });
  const total = Math.round(days.reduce((sum, d) => sum + (d.amount ?? 0), 0) * 100) / 100;
  return { days, total, unknownDays: days.filter((d) => d.amount === null).length };
}
