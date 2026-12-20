"use client";

import { useCallback, useRef, useState } from "react";
import { ReceiptText } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { SegmentSwitch } from "@/components/shared/segment-switch";
import { cashWalkInsAt, checksText } from "@/lib/hall/cash-seating";
import { checksCount } from "@/lib/hall/open-orders";
import type { HallDayReservation } from "@/lib/hall/map";
import { formatClock } from "@/lib/hall/time";
import type { HallTable } from "@/lib/hall/types";
import { errorText } from "@/lib/actions/error-text";
import { cashMerge } from "./hall-actions";
import { useHall } from "./hall-context";

/** Ответ на «Это они же?»: посадки кассы за выбранными столами и одна ли это компания. */
export type SamePartyAnswer = { cash: HallDayReservation[]; same: boolean };

/**
 * «Это они же?» (дизайн 2026-12-07): «Пришли», пересадка и посадка без резерва за стол, где
 * касса уже записала нетронутую посадку. «Это они» — после действия посадки объединяются
 * (`merge`). Спрашивать не о чем — `ask` отвечает сразу; окно закрыли — null.
 */
export function useSameParty() {
  const hall = useHall();
  const [asking, setAsking] = useState<{ cash: HallDayReservation[]; verb: string; codes: string } | null>(null);
  const [shown, setShown] = useState(asking);
  if (asking && asking !== shown) setShown(asking);
  const [same, setSame] = useState<"same" | "other">("same");
  const settle = useRef<((answer: SamePartyAnswer | null) => void) | null>(null);

  const ask = useCallback((
    tables: readonly HallTable[], verb: string, excludeId?: string, joined: readonly HallDayReservation[] = [],
  ): Promise<SamePartyAnswer | null> => {
    // `joined` объединятся и без вопроса — о них не спрашиваем.
    const cash = cashWalkInsAt(hall.occupancy, tables.map((t) => t.id), excludeId)
      .filter((r) => !joined.some((j) => j.id === r.id));
    if (cash.length === 0) return Promise.resolve({ cash, same: false });
    if (settle.current) return Promise.resolve(null);
    const codes = tables.filter((t) => cash.some((r) => r.tableIds.includes(t.id))).map((t) => t.code).join(", ");
    setSame("same");
    return new Promise((resolve) => {
      settle.current = resolve;
      setAsking({ cash, verb, codes });
    });
  }, [hall.occupancy]);

  const finish = useCallback((answer: SamePartyAnswer | null) => {
    settle.current?.(answer);
    settle.current = null;
    setAsking(null);
  }, []);

  /**
   * Забрать посадки кассы в `keepId`; ответ — новая ревизия (null — ничего не объединили).
   * Не бросает: действие, после которого объединяют, уже записано, а ревизию удачных шагов
   * терять нельзя. Не вышедшее — в уведомлении с «Повторить». `auto` — посадки, которые берём
   * без вопроса: про их чеки резерву уже могли сказать «не они» — тогда записи остаются разными.
   */
  const merge = useCallback(async function run(
    keepId: string, cash: readonly HallDayReservation[], auto: readonly HallDayReservation[] = [],
  ): Promise<number | null> {
    let revision: number | null = null;
    const left: HallDayReservation[] = [];
    let failure: unknown;
    for (const w of cash) {
      try {
        const res = await hall.apply(await cashMerge(keepId, w.id, auto.some((x) => x.id === w.id)));
        if (res.merged) revision = res.revision;
        else if (res.separate) {
          toast.info("Посадка по кассе осталась отдельно. Если это те же гости — «Объединить записи»", { duration: 15_000 });
        }
      } catch (e) {
        failure = e;
        left.push(w);
      }
    }
    if (left.length) {
      toast.error(`Не удалось объединить записи: ${errorText(failure, "проверьте стол")}`, {
        duration: 30_000,
        action: { label: "Повторить", onClick: () => void run(keepId, left, auto) },
      });
    }
    return revision;
  }, [hall]);

  const orders = shown
    ? hall.day.openOrders.filter((o) => shown.cash.some((r) => r.id === o.reservationId))
    : [];
  const since = shown ? Math.min(...shown.cash.map((r) => r.arrivedMin ?? r.startMin)) : 0;
  const dialog = shown && (
    <ConfirmDialog
      open={asking !== null}
      onOpenChange={(open) => { if (!open) finish(null); }}
      tone="default"
      icon={ReceiptText}
      title="Это они же?"
      description={`За столом ${shown.codes} касса уже записала гостей: с ${formatClock(since)}${
        orders.length ? `, ${checksText(checksCount(orders), orders.reduce((sum, o) => sum + o.total, 0))}` : ""
      }.`}
      confirmLabel={shown.verb}
      onConfirm={() => finish({ cash: shown.cash, same: same === "same" })}
    >
      <SegmentSwitch
        ariaLabel="Это они же?"
        className="flex w-full"
        buttonClassName="flex-1 text-sm"
        value={same}
        onChange={setSame}
        options={[{ value: "same", label: "Это они" }, { value: "other", label: "Другая компания" }]}
      />
    </ConfirmDialog>
  );

  return { ask, merge, dialog };
}
