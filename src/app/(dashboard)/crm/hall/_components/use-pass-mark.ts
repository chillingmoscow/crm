"use client";

import { useCallback, useRef, useState } from "react";
import { toast } from "sonner";
import { errorText } from "@/lib/actions/error-text";
import type { HallDayReservation } from "@/lib/hall/map";
import { reservationPass } from "./hall-actions";
import { useHall } from "./hall-context";

/**
 * «Пропуск заказан» на карточке стола и в мини-карточке резерва. Пока отметка
 * уходит в базу, галочка уже стоит в выбранном положении (`pending`); после
 * ответа экран перечитывает день, и галочку держит база — у всех устройств
 * зала. Отказ — уведомлением, галочка возвращается.
 */
export function usePassMark() {
  const hall = useHall();
  const [pending, setPending] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const inFlight = useRef(new Map<string, boolean>());
  const sync = () => setPending(new Map(inFlight.current));

  const ordered = useCallback(
    (r: HallDayReservation) => pending.get(r.id) ?? r.pass !== null,
    [pending],
  );

  const toggle = useCallback(async (r: HallDayReservation, next: boolean) => {
    if (inFlight.current.has(r.id)) return;
    inFlight.current.set(r.id, next);
    sync();
    try {
      await hall.apply(await reservationPass(r.id, next));
    } catch (e) {
      toast.error(errorText(e, "Не удалось сохранить отметку пропуска"));
    } finally {
      inFlight.current.delete(r.id);
      sync();
    }
  }, [hall]);

  return { ordered, toggle, busy: (r: HallDayReservation) => pending.has(r.id) };
}
