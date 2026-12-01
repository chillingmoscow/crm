"use client";

import { useEffect } from "react";

import { PersonAvatar } from "@/components/people/person-avatar";
import { StatusBadge } from "@/components/ui/status-badge";
import type { ActionResult } from "@/lib/actions/result";
import { cn } from "@/lib/utils";
import { CHECK_IN_EVENT } from "@/lib/workstation/check-in-text";
import { HOME_BLOCK_META } from "@/lib/workstation/home-blocks";
import { shiftSummaryParts } from "@/lib/workstation/home-shift";
import { BLOCK_SECTIONS } from "@/lib/workstation/pulse";

import { BlockEmpty } from "../../dashboard/_components/section";
import { refreshShiftBlock } from "../actions";
import type { ShiftBlockData } from "../data";
import { BlockFrame, useBlockData } from "./block-frame";
import { KpiStale, KpiTile } from "./kpi-tile";

/**
 * Блок «Смена сейчас» — две клетки сетки главной с одними данными:
 * - плитка «На смене · X из Y» в верхнем ряду (`tileClassName`): сколько пришло,
 *   кто опоздал и кто ещё не пришёл, полоска пришедших;
 * - колонка «Смена сейчас» (`className`): кто сегодня работает по опубликованному
 *   графику — аватар, имя, должность и время смены, статус прихода (отметки табеля
 *   и станции). Длинный список прокручивается внутри карточки.
 * Статусы пересчитываются при каждом обновлении блока (раз в минуту) и сразу
 * после «Отметить приход» на станции.
 */
export function ShiftBlock({
  initial,
  className,
  tileClassName,
}: {
  initial: ActionResult<ShiftBlockData>;
  className?: string;
  tileClassName?: string;
}) {
  const state = useBlockData(initial, refreshShiftBlock, BLOCK_SECTIONS.shift);
  const { data, failed, updatedAt, retry, retrying, refreshSoon } = state;
  // Отметка на этой станции: перечитать через общий шлюз — вместе с пульсом отметки
  // это одно чтение, а не два.
  useEffect(() => {
    window.addEventListener(CHECK_IN_EVENT, refreshSoon);
    return () => window.removeEventListener(CHECK_IN_EVENT, refreshSoon);
  }, [refreshSoon]);

  const summary = data?.summary ?? null;
  const parts = summary ? shiftSummaryParts(summary) : [];
  const pct = summary && summary.total > 0 ? Math.round((summary.arrived / summary.total) * 100) : 0;

  return (
    <>
      <KpiTile
        label="На смене"
        className={tileClassName}
        value={summary && summary.total > 0 ? `${summary.arrived} из ${summary.total}` : "—"}
        hint={
          summary === null ? (
            "Не удалось загрузить"
          ) : summary.total === 0 ? (
            "Сегодня никто не работает"
          ) : (
            <>
              {parts.map((p, i) => (
                <span key={p.text}>
                  {i > 0 ? " · " : null}
                  <span className={p.warning ? "text-amber-700 dark:text-amber-400" : undefined}>{p.text}</span>
                </span>
              ))}
            </>
          )
        }
      >
        {summary && summary.total > 0 ? (
          <div
            role="progressbar"
            aria-label="Пришли на смену"
            aria-valuemin={0}
            aria-valuemax={summary.total}
            aria-valuenow={summary.arrived}
            className="mt-3 h-1.5 overflow-hidden rounded-full bg-brand/[0.12]"
          >
            <div
              className="h-full rounded-full bg-brand transition-[width] duration-500 ease-[var(--ease-soft)]"
              style={{ width: `${pct}%` }}
            />
          </div>
        ) : null}
        {failed && data ? <KpiStale updatedAt={updatedAt} timezone={data.timezone} retry={() => void retry()} retrying={retrying} /> : null}
      </KpiTile>
      <BlockFrame
        title={HOME_BLOCK_META.shift.title}
        what="смену"
        link={{ href: "/schedule?view=list", label: "График" }}
        state={state}
        className={cn("flex flex-col", className)}
      >
        {(d) =>
          d.rows.length === 0 ? (
            <BlockEmpty>Сегодня никто не работает</BlockEmpty>
          ) : (
            <ul className="-mx-2 -mb-1.5 max-h-80 min-h-0 overflow-y-auto pb-1.5">
              {d.rows.map((p, i) => (
                <li
                  key={p.key}
                  className="table-row-in flex items-center gap-3 rounded-md px-2 py-2"
                  style={{ animationDelay: `${Math.min(i, 15) * 40}ms` }}
                >
                  <PersonAvatar src={p.avatarUrl} name={p.name} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{p.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{p.sub}</span>
                  </span>
                  <StatusBadge tone={p.status.tone} className="shrink-0">
                    {p.status.text}
                  </StatusBadge>
                </li>
              ))}
            </ul>
          )
        }
      </BlockFrame>
    </>
  );
}
