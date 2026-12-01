"use client";

import Link from "next/link";

import { StatusBadge } from "@/components/ui/status-badge";
import type { ActionResult } from "@/lib/actions/result";
import { cn } from "@/lib/utils";
import { HOME_BLOCK_META } from "@/lib/workstation/home-blocks";
import { reservationsEmptyText, reservationsFooter, staleText, type ReservationsBlockData } from "@/lib/workstation/home-reservations";
import { BLOCK_SECTIONS } from "@/lib/workstation/pulse";

import { BlockEmpty } from "../../dashboard/_components/section";
import { refreshReservationsBlock } from "../actions";
import { BlockFrame, useBlockData } from "./block-frame";

/**
 * «Резервы сегодня»: сверху цифры дня — «ждём / сидят / за день», ниже
 * ближайшие резервы, которые ещё ждём (опоздавшие — первыми); длинный список
 * прокручивается внутри карточки. Строка открывает резерв в «Резервах».
 */
export function ReservationsBlock({
  initial,
  className,
}: {
  initial: ActionResult<ReservationsBlockData>;
  className?: string;
}) {
  const state = useBlockData(initial, refreshReservationsBlock, BLOCK_SECTIONS.reservations);
  return (
    <BlockFrame
      title={HOME_BLOCK_META.reservations.title}
      what="резервы"
      link={{ href: "/crm/hall", label: "Все резервы" }}
      state={state}
      className={cn("flex flex-col", className)}
    >
      {(data) => {
        // «Сидят» уже в цифрах дня сверху — в строке под списком только «ещё N после …».
        const footer = reservationsFooter({ ...data, seatedTables: 0 });
        const stale = staleText(data.staleCount);
        return (
          <>
            <dl className="mb-3 flex gap-6">
              {(
                [
                  ["ждём", data.stats.waiting],
                  ["сидят", data.stats.seated],
                  ["за день", data.stats.day],
                ] as const
              ).map(([label, n]) => (
                <div key={label} className="flex flex-col-reverse">
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="text-xl font-semibold tabular-nums">{n.toLocaleString("ru-RU")}</dd>
                </div>
              ))}
            </dl>
            {data.rows.length === 0 ? (
              <BlockEmpty>{reservationsEmptyText(data)}</BlockEmpty>
            ) : (
              <ul className="-mx-2 -mb-1.5 max-h-64 min-h-0 overflow-y-auto pb-1.5">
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
