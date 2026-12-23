"use client";

import { useCallback, useState } from "react";
import { toast } from "sonner";

import { PersonAvatar } from "@/components/people/person-avatar";
import { Money } from "@/components/shared/money";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { errorText } from "@/lib/actions/error-text";
import { unwrapAction, type ActionResult } from "@/lib/actions/result";
import { cn } from "@/lib/utils";
import { OFFLINE_ACTION_TIP } from "@/lib/workstation/offline";
import { HOME_BLOCK_META } from "@/lib/workstation/home-blocks";
import { payoutRowView, type StationPayoutRow } from "@/lib/workstation/home-payouts";
import { BLOCK_SECTIONS } from "@/lib/workstation/pulse";

import { BlockEmpty } from "../../dashboard/_components/section";
import { markHandedOut, refreshPayoutsBlock } from "../actions";
import type { PayoutsBlockData } from "../data";
import { BlockFrame, useBlockData } from "./block-frame";
import { useRowFlash } from "./use-row-flash";

/** Сколько висит уведомление с «Отменить» — как в «Резервах». */
const UNDO_TOAST_MS = 15_000;
const FAILED = "Не удалось отметить выдачу";

/**
 * «Выплаты сегодня»: кому сегодня отдать наличные по плану выплат и сколько —
 * без расшифровки. Сама выдача остаётся системной (14:00 или кнопкой в
 * «Зарплате»); «Выдал(а)» — только отметка «отдал(а) на руки», деньги и план
 * не трогает. Ещё не выданные системой — серым, без кнопки, с подписью
 * «Будет выдано в 14:00» или «Ещё не выдано» (`plannedNote`). Повторное нажатие
 * по отмеченной строке снимает отметку. Строка обновляется из ответа действия.
 */
export function PayoutsBlock({ initial, className }: { initial: ActionResult<PayoutsBlockData>; className?: string }) {
  const state = useBlockData(initial, refreshPayoutsBlock, BLOCK_SECTIONS.payouts, "payouts");
  const { update } = state;
  const flash = useRowFlash(state.data?.rows, payoutKey, payoutSignature);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());

  const mark = useCallback(
    async (row: StationPayoutRow, done: boolean, undoable: boolean): Promise<void> => {
      setPending((s) => new Set(s).add(row.rowId));
      try {
        const next = unwrapAction(await markHandedOut(row.rowId, done));
        update((d) => ({ ...d, rows: d.rows.map((r) => (r.rowId === next.rowId ? next : r)) }));
        // Одно уведомление на строку: новое заменяет прежнее, чтобы «Отменить»
        // из устаревшего не откатывало уже снятую отметку; отмена его закрывает.
        // «Отменить» после снятия ставит отметку заново — с текущим временем и
        // тем, кто вошёл, а не прежними (прежние база не хранит): об этом и
        // говорит текст уведомления.
        if (undoable)
          toast.success(done ? "Отмечено" : "Отметка снята", {
            description: done ? undefined : "«Отменить» поставит отметку заново, с текущим временем",
            id: `payout-${row.rowId}`,
            duration: UNDO_TOAST_MS,
            action: { label: "Отменить", onClick: () => void mark(next, !done, false) },
          });
        else toast.dismiss(`payout-${row.rowId}`);
      } catch (e) {
        toast.error(errorText(e, FAILED));
      } finally {
        setPending((s) => {
          const out = new Set(s);
          out.delete(row.rowId);
          return out;
        });
      }
    },
    [update],
  );

  return (
    <BlockFrame title={HOME_BLOCK_META.payouts.title} what="выплаты" state={state} className={className}>
      {(data) =>
        data.rows.length === 0 ? (
          <BlockEmpty>Выплат сегодня нет</BlockEmpty>
        ) : (
          <ul className="-mx-2">
            {data.rows.map((row, i) => {
              const view = payoutRowView(row, data.timezone, data.plannedNote);
              const busy = pending.has(row.rowId);
              const planned = view.kind === "planned";
              const body = (
                <>
                  <PersonAvatar src={row.avatarUrl} name={row.name} interactive={false} />
                  <span className="min-w-0 flex-1">
                    <span className={cn("line-clamp-2 break-words text-sm font-medium", planned && "text-muted-foreground")}>
                      {row.name}
                    </span>
                    {planned ? <span className="block break-words text-xs text-muted-foreground">{view.note}</span> : null}
                    {/* На телефоне «Отдано …» — под именем: справа ему с суммой не хватает места. */}
                    {view.kind === "done" ? (
                      <StatusBadge tone="success" className="mt-1 sm:hidden">
                        {view.note}
                      </StatusBadge>
                    ) : null}
                  </span>
                  <Money
                    value={view.amount}
                    scale={data.scale}
                    className={cn("shrink-0 text-sm font-medium tabular-nums", planned && "text-muted-foreground")}
                  />
                </>
              );
              const style = { animationDelay: `${Math.min(i, 15) * 40}ms` };

              if (view.kind === "done")
                return (
                  <li key={row.rowId} className={cn("table-row-in rounded-md", flash.has(row.rowId) && "row-flash")} style={style}>
                    <button
                      type="button"
                      disabled={busy}
                      // Без связи не disabled, а aria-disabled: подсказка «Нет интернета» должна всплывать.
                      aria-disabled={state.offline || undefined}
                      onClick={() => {
                        if (!state.offline) void mark(row, false, true);
                      }}
                      aria-label={`Снять отметку о выдаче: ${row.name}`}
                      data-tip={state.offline ? OFFLINE_ACTION_TIP : "Нажмите, чтобы снять отметку"}
                      className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 aria-disabled:cursor-default aria-disabled:hover:bg-transparent"
                    >
                      {body}
                      <StatusBadge tone="success" className="hidden shrink-0 sm:inline-flex">
                        {view.note}
                      </StatusBadge>
                    </button>
                  </li>
                );

              return (
                <li
                  key={row.rowId}
                  className={cn("table-row-in flex items-center gap-3 rounded-md px-2 py-2", flash.has(row.rowId) && "row-flash")}
                  style={style}
                >
                  {body}
                  {view.kind === "ready" ? (
                    // Без связи — неактивна, подсказка на обёртке (у disabled-кнопки нет событий).
                    <span data-tip={state.offline ? OFFLINE_ACTION_TIP : undefined} className="inline-flex shrink-0">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy || state.offline}
                        onClick={() => void mark(row, true, true)}
                      >
                        Выдал(а)
                      </Button>
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )
      }
    </BlockFrame>
  );
}

// Подсветка изменённых строк: выдано системой, отмечено «Выдал(а)», сумма.
const payoutKey = (r: StationPayoutRow) => r.rowId;
const payoutSignature = (r: StationPayoutRow) => [r.state, r.issued, r.amount, r.handedOutAt ?? ""].join("|");
