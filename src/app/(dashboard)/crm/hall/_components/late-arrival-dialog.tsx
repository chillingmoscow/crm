"use client";

import { useRef } from "react";
import { Clock } from "lucide-react";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Button } from "@/components/ui/button";
import { LATE_GRACE_MIN } from "@/lib/hall/status";
import { formatClock } from "@/lib/hall/time";
import { firstName } from "./table-card";
import type { LateAsk } from "./use-reservation-actions";

/**
 * «Пришли» при опоздании больше 15 минут: опоздали гости или «Пришли» нажали
 * позже. Ответ — одним нажатием, без отдельного «Подтвердить» (решение Павла
 * 30.11.2026): основная кнопка «Опоздали на N мин» (и ⌘↵) записывает опоздание,
 * «Пришли вовремя, отмечаю позже» в теле окна сажает без опоздания. Приход в
 * обоих случаях — «сейчас»; записанное опоздание считает база.
 */
export function LateArrivalDialog({ ask }: { ask: LateAsk | null }) {
  // Окно доигрывает закрытие с прежним текстом.
  const last = useRef<LateAsk | null>(ask);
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
