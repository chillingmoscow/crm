"use client";

import Link from "next/link";

import { StatusBadge } from "@/components/ui/status-badge";
import type { ActionResult } from "@/lib/actions/result";
import { HOME_BLOCK_META } from "@/lib/workstation/home-blocks";
import { reservationsEmptyText, reservationsFooter, staleText, type ReservationsBlockData } from "@/lib/workstation/home-reservations";

import { BlockEmpty } from "../../dashboard/_components/section";
import { refreshReservationsBlock } from "../actions";
import { BlockFrame, useBlockData } from "./block-frame";

/**
 * «Резервы сегодня»: ближайшие резервы рабочего дня, которые ещё ждём
 * (опоздавшие — первыми). Строка открывает резерв в «Резервах».
 */
export function ReservationsBlock({
  initial,
  className,
}: {
  initial: ActionResult<ReservationsBlockData>;
  className?: string;
}) {
  const state = useBlockData(initial, refreshReservationsBlock);
  return (
    <BlockFrame
      title={HOME_BLOCK_META.reservations.title}
      what="резервы"
      link={{ href: "/crm/hall", label: "Все резервы" }}
      state={state}
      className={className}
    >
      {(data) => {
        const footer = reservationsFooter(data);
        const stale = staleText(data.staleCount);
        return (
          <>
            {data.rows.length === 0 ? (
              <BlockEmpty>{reservationsEmptyText(data)}</BlockEmpty>
            ) : (
              <ul className="-mx-2">
                {data.rows.map((r, i) => (
                  <li key={r.id} className="table-row-in" style={{ animationDelay: `${i * 40}ms` }}>
                    <Link
                      href={`/crm/hall?reservation=${encodeURIComponent(r.id)}&date=${data.businessDate}`}
                      className="flex items-center gap-3 rounded-md px-2 py-2 outline-none transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="w-12 shrink-0 text-sm font-semibold tabular-nums">{r.time}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{r.title}</span>
                        <span className="block truncate text-xs text-muted-foreground" data-tip={r.detail}>
                          {r.detail}
                        </span>
                      </span>
                      <StatusBadge tone={r.badge.tone} className="shrink-0">
                        {r.badge.label}
                      </StatusBadge>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {footer || stale ? (
              <p className="mt-3 text-xs text-muted-foreground">
                {footer}
                {footer && stale ? " · " : null}
                {stale ? (
                  <Link href="/crm/hall" className="text-brand outline-none focus-visible:underline">
                    {stale}
                  </Link>
                ) : null}
              </p>
            ) : null}
          </>
        );
      }}
    </BlockFrame>
  );
}
