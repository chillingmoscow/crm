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

/**
 * «Показатели дня»: оборот крупно (под ним чеки и сравнение с тем же днём
 * прошлой недели, когда оба дня закрыты), ниже чаевые и депозиты. Данные —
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
          <div className="space-y-5">
            <div>
              <p className="text-xs text-muted-foreground">Оборот</p>
              <p className="mt-2 text-[28px] font-semibold leading-[1.2] tracking-[-0.6px] tabular-nums">
                <AnimatedMoney value={m.turnover} scale={scale} />
              </p>
              {checks || comparison ? (
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {checks}
                  {checks && comparison ? " · " : null}
                  {comparison ? <span className={signedAmountClass(m.vsLastWeek)}>{comparison}</span> : null}
                </p>
              ) : null}
            </div>
            <div className="grid grid-cols-2 gap-4 border-t pt-5">
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">Чаевые</p>
                <p className="mt-1.5 text-xl font-semibold tabular-nums">
                  <AnimatedMoney value={m.tips} scale={scale} />
                </p>
              </div>
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">Депозиты</p>
                <p className="mt-1.5 text-xl font-semibold tabular-nums">
                  <AnimatedMoney value={m.deposits} scale={scale} />
                </p>
              </div>
            </div>
          </div>
        );
      }}
    </BlockFrame>
  );
}
