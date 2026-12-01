"use client";

import { AnimatedMoney } from "@/components/shared/animated-money";
import type { ActionResult } from "@/lib/actions/result";
import { signedAmountClass } from "@/lib/format/amount";
import { countRu } from "@/lib/format/plural";
import { HOME_BLOCK_META } from "@/lib/workstation/home-blocks";
import { tipsShareText } from "@/lib/workstation/home-metrics";
import { BLOCK_SECTIONS } from "@/lib/workstation/pulse";

import { BlockError, HomeSection } from "../../dashboard/_components/section";
import { refreshMetricsBlock } from "../actions";
import type { MetricsBlockData } from "../data";
import { useBlockData } from "./block-frame";
import { KpiStale, KpiTile } from "./kpi-tile";

/**
 * «Показатели дня» — три плитки верхнего ряда: «Оборот» (под ним чеки и
 * сравнение с тем же днём прошлой недели, когда оба дня закрыты), «Чаевые»
 * (доля от оборота), «Депозиты». Данные — «Смены» продаж за рабочий день
 * станции. Ссылки в продажи нет: со станции ведут только станционные разделы.
 * Плитки — прямые клетки сетки главной (`tileClassName`); первая загрузка не
 * удалась — одна карточка ошибки на месте трёх плиток (`errorClassName`).
 */
export function MetricsBlock({
  initial,
  tileClassName,
  errorClassName,
}: {
  initial: ActionResult<MetricsBlockData>;
  tileClassName?: string;
  errorClassName?: string;
}) {
  const state = useBlockData(initial, refreshMetricsBlock, BLOCK_SECTIONS.metrics, "metrics");
  const { data, failed, updatedAt, retry, retrying } = state;

  if (data === null)
    return (
      <HomeSection title={HOME_BLOCK_META.metrics.title} className={errorClassName}>
        <BlockError what="показатели" onRetry={() => void retry()} retrying={retrying} />
      </HomeSection>
    );

  const { metrics: m, comparison, scale } = data;
  const checks = m.checks !== null ? countRu(m.checks, "чек", "чека", "чеков") : null;
  const empty = m.empty ? "Продаж за сегодня пока нет" : null;
  return (
    <>
      <KpiTile
        label="Оборот"
        className={tileClassName}
        value={m.empty ? "—" : <AnimatedMoney value={m.turnover} scale={scale} />}
        hint={
          empty ??
          (checks || comparison ? (
            <>
              {checks}
              {checks && comparison ? " · " : null}
              {comparison ? <span className={signedAmountClass(m.vsLastWeek)}>{comparison}</span> : null}
            </>
          ) : null)
        }
      >
        {failed ? <KpiStale updatedAt={updatedAt} timezone={data.timezone} retry={() => void retry()} retrying={retrying} /> : null}
      </KpiTile>
      <KpiTile
        label="Чаевые"
        className={tileClassName}
        value={m.empty ? "—" : <AnimatedMoney value={m.tips} scale={scale} />}
        hint={tipsShareText(m.tips, m.turnover)}
      />
      <KpiTile
        label="Депозиты"
        className={tileClassName}
        value={m.empty ? "—" : <AnimatedMoney value={m.deposits} scale={scale} />}
      />
    </>
  );
}
