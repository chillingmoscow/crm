"use client";

import { PersonAvatar } from "@/components/people/person-avatar";
import { StatusBadge } from "@/components/ui/status-badge";
import type { ActionResult } from "@/lib/actions/result";
import { HOME_BLOCK_META } from "@/lib/workstation/home-blocks";

import { BlockEmpty } from "../../dashboard/_components/section";
import { refreshShiftBlock } from "../actions";
import type { ShiftBlockData } from "../data";
import { BlockFrame, useBlockData } from "./block-frame";

/**
 * «Смена сейчас»: кто сегодня работает по опубликованному графику — аватар,
 * имя, должность и время смены, статус прихода (отметки из Quick Resto).
 * Статусы пересчитываются при каждом обновлении блока (раз в минуту).
 */
export function ShiftBlock({ initial, className }: { initial: ActionResult<ShiftBlockData>; className?: string }) {
  const state = useBlockData(initial, refreshShiftBlock);

  return (
    <BlockFrame
      title={HOME_BLOCK_META.shift.title}
      what="смену"
      link={{ href: "/schedule?view=list", label: "График" }}
      state={state}
      className={className}
    >
      {(data) =>
        data.rows.length === 0 ? (
          <BlockEmpty>Сегодня никто не работает</BlockEmpty>
        ) : (
          <ul className="-mx-2">
            {data.rows.map((p, i) => (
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
  );
}
