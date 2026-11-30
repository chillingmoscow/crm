"use client";

import { AnimatedMoney } from "@/components/shared/animated-money";
import type { ActionResult } from "@/lib/actions/result";
import { signedAmountClass } from "@/lib/format/amount";
import { countRu } from "@/lib/format/plural";
import { HOME_BLOCK_META } from "@/lib/workstation/home-blocks";

import { BlockEmpty } from "../../dashboard/_components/section";
import { refreshMetricsBlock } from "../actions";
import type { MetricsBlockData } from "../data";
import { BlockFrame, useBlockData } from "./block-frame";
import s from "./metrics-block.module.css";

/**
 * «Показатели дня»: оборот, чаевые и депозиты в ряд (под оборотом — чеки и
 * сравнение с тем же днём прошлой недели, когда оба дня закрыты). Данные —
 * «Смены» продаж за рабочий день станции. Ссылки в продажи нет: со станции
 * ведут только станционные разделы.
 */
export function MetricsBlock({ initial, className }: { initial: ActionResult<MetricsBlockData>; className?: string }) {
  const state = useBlockData(initial, refreshMetricsBlock);

  return (
    <BlockFrame title={HOME_BLOCK_META.metrics.title} what="показатели" state={state} className={className}>
      {({ metrics: m, comparison, scale }) => {
        if (m.empty) return <BlockEmpty>Данных о продажах за сегодня пока нет</BlockEmpty>;
        const checks = m.checks !== null ? countRu(m.checks, "чек", "чека", "чеков") : null;
        return (
          <div className={s.wrap}>
            <div className={s.grid}>
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">Оборот</p>
                <strong className={s.value}>
                  <AnimatedMoney value={m.turnover} scale={scale} />
                </strong>
                {checks || comparison ? (
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    {checks}
                    {checks && comparison ? " · " : null}
                    {comparison ? <span className={signedAmountClass(m.vsLastWeek)}>{comparison}</span> : null}
                  </p>
                ) : null}
              </div>
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">Чаевые</p>
                <strong className={s.value}>
                  <AnimatedMoney value={m.tips} scale={scale} />
                </strong>
              </div>
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">Депозиты</p>
                <strong className={s.value}>
                  <AnimatedMoney value={m.deposits} scale={scale} />
                </strong>
              </div>
            </div>
          </div>
        );
      }}
    </BlockFrame>
  );
}
