"use client";

import { useState } from "react";
import { ReceiptText, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { errorText } from "@/lib/actions/error-text";
import { pluralRu } from "@/lib/format/plural";
import { closedWithOpenCheck } from "@/lib/hall/cash-return";
import type { HallDayReservation } from "@/lib/hall/map";
import { clockIn, type TableOrders } from "@/lib/hall/open-orders";
import { formatClock } from "@/lib/hall/time";
import type { HallTable } from "@/lib/hall/types";
import { cashReturn } from "./hall-actions";
import { useHall } from "./hall-context";
import { GuestAvatar, guestCount, noGuestText } from "./table-card";

/**
 * Что на кассе у стола, где по «Резервам» никто не сидит: сумма, гости, с какого времени. Если
 * стол закрыли, а чек ещё открыт, — кто там сидел и «Вернуть за стол».
 */
export function CashTableInfo({
  table, order, disabled, returning, onReturning, onReturned,
}: {
  table: HallTable;
  order: TableOrders;
  /** В окне идёт другое действие — возвращать нельзя. */
  disabled: boolean;
  returning: string | null;
  onReturning: (id: string | null) => void;
  onReturned: () => void;
}) {
  const hall = useHall();
  const [error, setError] = useState<string | null>(null);
  const sat = closedWithOpenCheck(hall.day.openOrders, hall.day.reservations, table.id);
  const money = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 }).format(Math.round(order.total));
  const facts = [
    { label: "Сумма", value: `${money} ₽` },
    ...(order.guests > 0 ? [{ label: pluralRu(order.guests, "Гость", "Гостя", "Гостей"), value: String(order.guests) }] : []),
    { label: "Открыт", value: `с ${clockIn(new Date(order.openedAt), hall.day.timezone)}` },
  ];

  const bringBack = async (r: HallDayReservation) => {
    if (disabled || returning) return;
    onReturning(r.id);
    setError(null);
    try {
      await hall.apply(await cashReturn(r.id, r.revision));
      hall.flashTable(table.id, "success");
      toast.success(`Гости снова за столом ${table.code}`);
      onReturned();
    } catch (e) {
      setError(errorText(e, "Не удалось вернуть гостей за стол"));
      onReturning(null);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3">
        <div className="mb-2 flex items-center gap-2 text-[13px] font-medium">
          <ReceiptText className="size-4 shrink-0" aria-hidden />
          Заказ на кассе
        </div>
        <dl className="flex flex-wrap gap-x-6 gap-y-2">
          {facts.map((f) => (
            <div key={f.label}>
              <dt className="text-xs text-muted-foreground">{f.label}</dt>
              <dd className="text-sm font-semibold tabular-nums">{f.value}</dd>
            </div>
          ))}
        </dl>
      </div>

      {sat.map((r) => (
        <div key={r.id} className="rounded-lg border p-3">
          <p className="mb-2 text-xs text-muted-foreground">
            {r.finishedMin === null ? "Стол закрыли" : `Стол закрыли в ${formatClock(r.finishedMin)}`}, а чек ещё открыт
          </p>
          <div className="flex items-center gap-3">
            {r.guest && <GuestAvatar guest={r.guest} />}
            <div className="min-w-0 flex-1">
              <div className="break-words text-sm font-medium">{r.guest?.name ?? noGuestText(r)}</div>
              <div className="text-xs text-muted-foreground">
                {guestCount(r.partySize)}, с {formatClock(r.arrivedMin ?? r.startMin)}
              </div>
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="mt-3 w-full"
            disabled={disabled || (returning !== null && returning !== r.id)}
            status={returning === r.id ? "pending" : undefined}
            onClick={() => void bringBack(r)}
          >
            <RotateCcw />
            Вернуть за стол
          </Button>
        </div>
      ))}
      {error && <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-[13px] text-destructive">{error}</p>}
      {sat.length > 0 && <p className="border-t pt-3 text-[13px] text-muted-foreground">Если это уже другие люди, разместите их ниже</p>}
    </div>
  );
}
