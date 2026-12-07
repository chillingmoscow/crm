"use client";

import { useState } from "react";
import { Receipt } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Field } from "@/components/ui/field";
import { TimeCombobox } from "@/components/shared/time-combobox";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { errorText } from "@/lib/actions/error-text";
import { cashCorrection, correctionTimes } from "@/lib/hall/cash-correct";
import type { HallDayReservation } from "@/lib/hall/map";
import { dayMinutesToIso, formatClock } from "@/lib/hall/time";
import { correctReservation } from "./hall-actions";
import { useHall } from "./hall-context";
import { useWideScreen } from "./use-reservation-actions";

/**
 * Пометка «Заполнено по кассе» у забытого резерва, который разобрала касса, и исправление:
 * «Гости не приходили» (обычная неявка, идёт гостю) или «Гости приходили» (стол и время).
 */
export function CashFilled({ r }: { r: HallDayReservation }) {
  const hall = useHall();
  const { day, today } = hall;
  // На телефоне «Резервы» — только просмотр.
  const wide = useWideScreen();
  const fix = day.canManage && wide ? cashCorrection(r, day.businessDate, today) : null;
  const times = correctionTimes(r, day.dayStartHour);
  const [open, setOpen] = useState(false);
  const [tableId, setTableId] = useState(r.tableIds[0] ?? "");
  const [arrived, setArrived] = useState(times.arrived);
  const [left, setLeft] = useState(times.left);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const came = fix === "came";
  const tables = day.tables.filter((t) => !t.archived);
  // Мероприятие остаётся на своих столах; стол выбирают только у резерва на один стол.
  const pickTable = r.tableIds.length < 2;

  const show = () => {
    setTableId(r.tableIds[0] ?? "");
    setArrived(times.arrived);
    setLeft(times.left);
    setError(null);
    setOpen(true);
  };
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      const input = came
        ? {
          tableIds: pickTable ? [tableId] : r.tableIds,
          arrivedAt: dayMinutesToIso(day.businessDate, arrived, day.timezone),
          finishedAt: dayMinutesToIso(day.businessDate, left, day.timezone),
        }
        : {};
      await hall.apply(await correctReservation(r.id, r.revision, came, input));
      toast.success("Резерв исправлен");
      setOpen(false);
    } catch (e) {
      setError(errorText(e, "Не удалось исправить резерв"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-muted p-3">
      <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
        <Receipt className="size-4 shrink-0" />
        Заполнено по кассе
      </p>
      {fix && (
        <Button variant="outline" size="sm" onClick={show}>
          {came ? "Гости приходили" : "Гости не приходили"}
        </Button>
      )}
      <ConfirmDialog
        open={open}
        onOpenChange={(o) => {
          if (!busy) setOpen(o);
        }}
        tone="default"
        icon={Receipt}
        title={came ? "Гости приходили?" : "Гости не приходили?"}
        description={`Резерв на ${formatClock(r.startMin)}.`}
        confirmLabel={came ? "Отметить визит" : "Отметить неявку"}
        busy={busy}
        confirmDisabled={came && (left < arrived || (pickTable && !tableId))}
        consequences={came ? [] : [{ kind: "info", text: "Неявка попадёт в историю гостя" }]}
        error={error ?? (came && left < arrived ? "Время ухода раньше времени прихода" : null)}
        onConfirm={() => void confirm()}
      >
        {came && (
          <div className="space-y-3">
            {pickTable && (
              <Field label="Стол">
                {(control) => (
                  <Select value={tableId} onValueChange={setTableId}>
                    <SelectTrigger {...control}>
                      <SelectValue placeholder="Выберите стол" />
                    </SelectTrigger>
                    <SelectContent>
                      {tables.map((t) => (
                        <SelectItem key={t.id} value={t.id}>{t.code} {t.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </Field>
            )}
            <div className="grid grid-cols-2 gap-3">
              <TimeCombobox label="Пришли в" value={arrived} onChange={setArrived} options={times.options} parse={times.parse} format={formatClock} inputMode="numeric" />
              <TimeCombobox label="Ушли в" value={left} onChange={setLeft} options={times.options} parse={times.parse} format={formatClock} inputMode="numeric" />
            </div>
          </div>
        )}
      </ConfirmDialog>
    </div>
  );
}
