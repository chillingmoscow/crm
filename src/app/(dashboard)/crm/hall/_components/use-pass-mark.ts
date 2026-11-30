"use client";

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { errorText } from "@/lib/actions/error-text";
import type { HallDay, HallDayReservation } from "@/lib/hall/map";
import { reservationPass } from "./hall-actions";
import { useHall } from "./hall-context";

/**
 * Отметка «Пропуск заказан», пока она уходит в базу, — одна на экран: карточка стола
 * и мини-карточка резерва читают одно и то же значение и не расходятся.
 *
 * `desired` — что выбрала хостес. Пока команда в полёте (`day === undefined`) и после
 * её успеха, пока экран не получил свежий день (`day` — день, который был на экране в
 * момент ответа), галочка держит выбранное: если перечитать день не удалось, отметка
 * не откатывается. Пришёл другой день — дальше правду показывает он. Ошибка самой
 * команды снимает запись сразу.
 */
type Pending = { desired: boolean; day: HallDay | null | undefined };

let pending: ReadonlyMap<string, Pending> = new Map();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
const snapshot = () => pending;
const EMPTY: ReadonlyMap<string, Pending> = new Map();
function update(fn: (m: Map<string, Pending>) => void) {
  const next = new Map(pending);
  fn(next);
  pending = next;
  listeners.forEach((l) => l());
}

export function usePassMark() {
  const hall = useHall();
  const map = useSyncExternalStore(subscribe, snapshot, () => EMPTY);
  // День на экране сейчас (а не на момент нажатия): пока команда шла, канал мог уже
  // привезти новый день.
  const dayRef = useRef(hall.day);
  useEffect(() => {
    dayRef.current = hall.day;
  });

  // Свежий день после ответа команды — отпускаем выбранное: его теперь держит база.
  useEffect(() => {
    if ([...map.values()].some((p) => p.day !== undefined && p.day !== hall.day)) {
      update((m) => {
        for (const [id, p] of m) if (p.day !== undefined && p.day !== hall.day) m.delete(id);
      });
    }
  }, [map, hall.day]);

  const ordered = useCallback(
    (r: HallDayReservation) => map.get(r.id)?.desired ?? r.pass !== null,
    [map],
  );
  const busy = useCallback((r: HallDayReservation) => map.get(r.id)?.day === undefined && map.has(r.id), [map]);

  const toggle = useCallback(async (r: HallDayReservation, next: boolean) => {
    if (pending.get(r.id)?.day === undefined && pending.has(r.id)) return;
    update((m) => void m.set(r.id, { desired: next, day: undefined }));
    let result;
    try {
      result = await reservationPass(r.id, next);
    } catch (e) {
      result = { ok: false as const, error: errorText(e, "Не удалось сохранить отметку пропуска") };
    }
    if (!result.ok) {
      update((m) => void m.delete(r.id));
      toast.error(errorText(new Error(result.error), "Не удалось сохранить отметку пропуска"));
      void hall.refresh();
      return;
    }
    // Команда прошла: держим выбранное до следующего дня на экране (или навсегда, если
    // перечитать не удалось, — пока не придёт любой следующий день).
    update((m) => void m.set(r.id, { desired: next, day: dayRef.current }));
    await hall.refresh();
  }, [hall]);

  return { ordered, toggle, busy };
}
