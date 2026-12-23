import { countRu } from "../format/plural.ts";
import { effectiveMetrics, type SalesDay } from "./types.ts";

const MONTHS_GENITIVE = [
  "января", "февраля", "марта", "апреля", "мая", "июня",
  "июля", "августа", "сентября", "октября", "ноября", "декабря",
];

type PlanDay = Pick<SalesDay, "business_date" | "status" | "calculated" | "overrides">;

/**
 * День, в который накопленный оборот месяца дошёл до плана. `null` — план не
 * закрыт или день не назвать честно: до него есть смена, у которой оборот неизвестен.
 */
export function planClosedOn(plan: number, month: string, days: PlanDay[]): string | null {
  if (!(plan > 0)) return null;
  const sorted = days
    .filter((d) => d.business_date.startsWith(month))
    .sort((a, b) => a.business_date.localeCompare(b.business_date));
  let sum = 0;
  for (const d of sorted) {
    const turnover = effectiveMetrics(d).turnover;
    if (turnover === null || !Number.isFinite(turnover)) return null;
    // Копейки складываем целыми: иначе хвост дробей сдвигает день закрытия.
    sum += Math.round(turnover * 100);
    if (sum >= Math.round(plan * 100)) return d.business_date;
  }
  return null;
}

/** «План декабря закрыт за 9 дней до конца»; день неизвестен — «План декабря закрыт». */
export function planClosedText(month: string, closedOn: string | null): string {
  const [year, m] = month.split("-").map(Number);
  const text = `План ${MONTHS_GENITIVE[m - 1]} закрыт`;
  if (!closedOn) return text;
  const left = new Date(Date.UTC(year, m, 0)).getUTCDate() - Number(closedOn.slice(8, 10));
  return left > 0
    ? `${text} за ${countRu(left, "день", "дня", "дней")} до конца`
    : `${text} в последний день месяца`;
}
