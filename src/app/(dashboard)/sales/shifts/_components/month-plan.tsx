"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Metric } from "@/components/shared/metric-strip";
import { formatRub } from "@/components/shared/money";
import { AnimatedMoney } from "@/components/shared/animated-money";
import { countRu } from "@/lib/format/plural";
import { planProgress, FORECAST_MIN_SHIFTS } from "@/lib/sales/plan";
import { planClosedOn, planClosedText } from "@/lib/sales/plan-closed";
import type { SalesDay } from "@/lib/sales/types";
import s from "./month-plan.module.css";

const percent = (ratio: number) =>
  `${new Intl.NumberFormat("ru-RU").format(Math.round(ratio * 100))} %`;

/**
 * Показать ли блик на полоске: план текущего месяца закрыт, и этот браузер ещё
 * не отмечал его. План подняли и закрыли снова — ключ другой, отметим ещё раз.
 */
function usePlanJustClosed(key: string | null) {
  const [shine, setShine] = useState<string | null>(null);
  useEffect(() => {
    if (!key) return;
    try {
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, "1");
    } catch {
      return; // хранилище закрыто — блика нет, чтобы он не повторялся каждый раз
    }
    setShine(key);
    // Блик один: вернулись к месяцу листанием — полоска рисуется уже без него.
    window.setTimeout(() => setShine(null), 4000);
  }, [key]);
  return key !== null && shine === key;
}

/**
 * Плитка «Оборот» в итогах месяца на «Сменах». С планом под суммой —
 * полоска «оборот к плану» (тёмная часть — факт, светлая следом — прогноз
 * на конец месяца), «87 % из 3 800 000 ₽» и «Прогноз 93 % плана»; как
 * считается прогноз — в подсказке. План выполнен — «План декабря закрыт за
 * 9 дней до конца» и один раз блик по полоске. Без плана — число смен и, тем, кто задаёт план,
 * ссылка «Задать план».
 */
export function TurnoverMetric({
  label,
  value,
  fallbackHint,
  plan,
  month,
  today,
  venueId,
  days,
  canConfigure,
}: {
  label: string;
  value: number | null;
  /** Подпись под суммой без плана: «За 28 смен», «С учётом фильтров». */
  fallbackHint: string;
  /** `undefined` — план не загружали, `null` — плана нет. */
  plan: number | null | undefined;
  month: string;
  today: string;
  venueId: string;
  /** Все смены месяца, без фильтров таблицы. */
  days: SalesDay[];
  canConfigure: boolean;
}) {
  // План месяца задаётся в «Статистике» (вместе с долей алкоголя и прогнозом).
  const settingsHref = `/sales/statistics?plan=${month}`;
  const planLink = canConfigure && plan !== undefined && (plan !== null || month >= today.slice(0, 7)) ? (
    <Link
      href={settingsHref}
      className="text-xs font-normal text-brand hover:underline"
    >
      {plan === null ? "Задать план" : "План"}
    </Link>
  ) : null;
  const p = plan ? planProgress({ plan, month, today, days }) : null;
  const closed = p !== null && p.ratio !== null && p.ratio >= 1;
  const justClosed = usePlanJustClosed(
    closed && p.phase === "current" ? `sheerly.plan-closed.${venueId}.${month}.${plan}` : null,
  );
  if (!plan || !p)
    return (
      <Metric
        primary
        label={label}
        icon={planLink}
        value={<AnimatedMoney value={value} />}
        hint={fallbackHint}
      />
    );
  const fact = p.ratio ?? 0;
  const forecast = p.forecast?.ratio ?? null;
  const forecastTip = p.forecast
    ? `Прогноз на конец месяца ${formatRub(p.forecast.value)}: оборот на сейчас и средний оборот закрытой смены ${formatRub(p.forecast.pace)} × ${
        p.forecast.remaining > 0
          ? `ещё ${countRu(p.forecast.remaining, "смену", "смены", "смен")}`
          : "0 смен"
      }. Сколько смен впереди, считаем по тому, как заведение работало в прошедшие дни месяца`
    : `Прогноз появится, когда закроются ${countRu(FORECAST_MIN_SHIFTS, "смена", "смены", "смен")}`;
  const text =
    p.phase === "future"
      ? `План ${formatRub(plan)}, месяц ещё не начался`
      : p.ratio === null
        ? `План ${formatRub(plan)}, оборота пока нет`
        : `${percent(p.ratio)} из ${formatRub(plan)}`;
  return (
    <Metric
      primary
      label={label}
      icon={planLink}
      value={<AnimatedMoney value={value} />}
      hint={
        <>
          <span
            className={s.bar}
            role="progressbar"
            aria-label="Оборот к плану месяца"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(Math.min(fact, 1) * 100)}
          >
            {forecast !== null && (
              <span
                key={`f-${month}`}
                className={s.forecast}
                style={{ width: `${Math.min(forecast, 1) * 100}%` }}
              />
            )}
            <span
              key={`a-${month}`}
              className={justClosed ? `${s.fact} ${s.shine}` : s.fact}
              style={{ width: `${Math.min(fact, 1) * 100}%` }}
            />
          </span>
          {closed && (
            <span className="block font-medium text-foreground">
              {planClosedText(month, planClosedOn(plan, month, days))}
            </span>
          )}
          <span className="block">{text}</span>
          {p.phase === "current" && p.ratio !== null && !closed && (
            <span className="block">
              <span
                data-tip={forecastTip}
                className="underline decoration-dotted underline-offset-2"
              >
                {p.forecast
                  ? `Прогноз ${percent(p.forecast.ratio)} плана`
                  : "Прогноза пока нет"}
              </span>
            </span>
          )}
        </>
      }
    />
  );
}
