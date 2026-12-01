"use client";

import { useRef } from "react";
import { Clock } from "lucide-react";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Button } from "@/components/ui/button";
import { LATE_GRACE_MIN } from "@/lib/hall/status";
import { firstName, type HallDayReservation } from "@/lib/hall/map";
import { formatClock } from "@/lib/hall/time";
import type { LateAsk } from "./use-reservation-actions";

/**
 * Вопрос окна: из резерва нужны только гость и начало — так окно открывает и подсказка
 * станции «это резерв?» (`StationHallAlerts`) без данных «Зала».
 */
export type LateArrivalAsk = Omit<LateAsk, "r"> & {
  r: { guest: Pick<NonNullable<HallDayReservation["guest"]>, "name"> | null; startMin: number };
};

/**
 * «Пришли» при опоздании больше 15 минут: опоздали гости или «Пришли» нажали
 * позже. Ответ — одним нажатием, без отдельного «Подтвердить» (решение Павла
 * 30.11.2026): основная кнопка «Опоздали на N мин» (и ⌘↵) записывает опоздание,
 * «Пришли вовремя, отмечаю позже» в теле окна сажает без опоздания. Приход в
 * обоих случаях — «сейчас»; записанное опоздание считает база.
 */
export function LateArrivalDialog({ ask }: { ask: LateArrivalAsk | null }) {
  // Окно доигрывает закрытие с прежним текстом.
  const last = useRef<LateArrivalAsk | null>(ask);
  if (ask) last.current = ask;
  const shown = ask ?? last.current;
  if (!shown) return null;

  return (
    <ConfirmDialog
      open={ask !== null}
      onOpenChange={(o) => { if (!o) ask?.cancel(); }}
      tone="warning"
      icon={Clock}
      title={`Гости опоздали на ${shown.lateMin} мин?`}
      description={`${firstName(shown.r.guest)}, резерв на ${formatClock(shown.r.startMin)}. До ${LATE_GRACE_MIN} минут опоздание не считается.`}
      confirmLabel={`Опоздали на ${shown.lateMin} мин`}
      busy={shown.busy}
      onConfirm={() => ask?.choose(true)}
    >
      <Button
        type="button"
        variant="outline"
        className="h-auto w-full flex-col items-start gap-0.5 px-3 py-2.5 text-left"
        disabled={shown.busy}
        onClick={() => ask?.choose(false)}
      >
        <span className="font-medium">Пришли вовремя, отмечаю позже</span>
        <span className="text-[13px] font-normal text-muted-foreground">Опоздание не записывается</span>
      </Button>
    </ConfirmDialog>
  );
}
