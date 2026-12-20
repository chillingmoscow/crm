/**
 * Блок «Показатели дня» главной станции: оборот, чеки, чаевые и депозиты
 * рабочего дня из «Смен» продаж и сравнение с тем же днём прошлой недели.
 * Чистый модуль без React и Next.
 */
import { formatChange, relativeChange } from "../finance/dashboard-compare.ts";
import { effectiveMetrics, type DayStatus, type Metrics } from "../sales/types.ts";

/** День из `station_home_metrics()`: только оборот, чеки, чаевые и депозиты. */
export type StationMetricsDay = {
  status: DayStatus;
  calculated: Partial<Metrics>;
  overrides: Partial<Metrics>;
};

export type StationMetricsRaw = {
  businessDate: string;
  today: StationMetricsDay | null;
  lastWeek: StationMetricsDay | null;
};

export type DayMetrics = {
  turnover: number | null;
  checks: number | null;
  tips: number | null;
  deposits: number | null;
  /** Доля к тому же дню прошлой недели (0.2 = +20%); только когда оба дня закрыты. */
  vsLastWeek: number | null;
  /** За сегодня в продажах ещё ничего нет. */
  empty: boolean;
};

const effective = (d: StationMetricsDay) =>
  effectiveMetrics({ calculated: d.calculated ?? {}, overrides: d.overrides ?? {} });

/**
 * Времени закрытия чеков в данных продаж нет, поэтому «к тому же часу»
 * сравнить нельзя: сравнение — только когда оба дня закрыты (`complete`).
 */
export function dayMetrics(raw: StationMetricsRaw): DayMetrics {
  if (!raw.today)
    return { turnover: null, checks: null, tips: null, deposits: null, vsLastWeek: null, empty: true };
  const m = effective(raw.today);
  let vsLastWeek: number | null = null;
  if (raw.today.status === "complete" && raw.lastWeek?.status === "complete" && m.turnover !== null) {
    const last = effective(raw.lastWeek).turnover;
    if (last !== null) vsLastWeek = relativeChange(m.turnover, last);
  }
  return { turnover: m.turnover, checks: m.checks, tips: m.tips, deposits: m.deposits, vsLastWeek, empty: false };
}

/** «к прошлой пятнице»: день недели в дательном падеже, по индексу `getUTCDay()`. */
const TO_LAST_WEEKDAY = [
  "к прошлому воскресенью",
  "к прошлому понедельнику",
  "к прошлому вторнику",
  "к прошлой среде",
  "к прошлому четвергу",
  "к прошлой пятнице",
  "к прошлой субботе",
];

/** «+20% к прошлой пятнице»; день недели — сегодняшнего рабочего дня (он же у дня неделей раньше). */
export function comparisonText(change: number, businessDate: string): string {
  const weekday = new Date(`${businessDate}T00:00:00Z`).getUTCDay();
  return `${formatChange(change)} ${TO_LAST_WEEKDAY[weekday]}`;
}

/**
 * Данные блока из ответа `station_home_metrics()`: показатели и подпись
 * сравнения. Пустой ответ (null) — то же, что «за сегодня данных нет».
 */
export function metricsSummary(raw: StationMetricsRaw | null): { metrics: DayMetrics; comparison: string | null } {
  const metrics = dayMetrics(raw ?? { businessDate: "", today: null, lastWeek: null });
  return {
    metrics,
    comparison: raw && metrics.vsLastWeek !== null ? comparisonText(metrics.vsLastWeek, raw.businessDate) : null,
  };
}

const SHARE = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });

/** Подпись плитки «Чаевые»: «2,1% от оборота»; без оборота или чаевых — null. */
export function tipsShareText(tips: number | null, turnover: number | null): string | null {
  if (tips === null || turnover === null || turnover <= 0) return null;
  return `${SHARE.format((tips / turnover) * 100)}% от оборота`;
}
