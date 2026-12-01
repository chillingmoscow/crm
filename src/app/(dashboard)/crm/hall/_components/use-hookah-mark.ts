"use client";

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { errorText } from "@/lib/actions/error-text";
import { unwrapAction } from "@/lib/actions/result";
import type { HallDay, HallDayReservation } from "@/lib/hall/map";
import { reservationHookahHanded } from "./hall-actions";
import { useHall } from "./hall-context";

/**
 * Отметка «Кальян передан» (галочка «Кальян к приходу» на карточке стола и в мини-карточке
 * резерва), пока она уходит в базу, — одна на экран, как `usePassMark`. Отметка в одну
 * сторону: снять её нельзя. Пока команда в полёте и после успеха — галочка стоит; свежий день
 * (`hall.refresh` или пульс от базы) приносит `hookah.handed`, и строка уходит с карточки.
 * Ошибка — галочка снимается, текст в тосте.
 */
type Pending = { day: HallDay | null | undefined };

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

export function useHookahMark() {
  const hall = useHall();
  const map = useSyncExternalStore(subscribe, snapshot, () => EMPTY);
  // День на экране в момент ответа (а не нажатия): канал мог привезти новый, пока команда шла.
  const dayRef = useRef(hall.day);
  useEffect(() => {
    dayRef.current = hall.day;
  });

  // Свежий день после ответа команды — отпускаем: дальше правду держит база.
  useEffect(() => {
    if ([...map.values()].some((p) => p.day !== undefined && p.day !== hall.day)) {
      update((m) => {
        for (const [id, p] of m) if (p.day !== undefined && p.day !== hall.day) m.delete(id);
      });
    }
  }, [map, hall.day]);

  const handed = useCallback((r: HallDayReservation) => map.has(r.id) || r.hookah?.handed === true, [map]);
  const busy = useCallback((r: HallDayReservation) => map.has(r.id) && map.get(r.id)?.day === undefined, [map]);

  const hand = useCallback(async (r: HallDayReservation) => {
    if (pending.has(r.id)) return;
    update((m) => void m.set(r.id, { day: undefined }));
    try {
      unwrapAction(await reservationHookahHanded(r.id));
    } catch (e) {
      update((m) => void m.delete(r.id));
      toast.error(errorText(e, "Не удалось отметить кальян"));
      void hall.refresh();
      return;
    }
    update((m) => void m.set(r.id, { day: dayRef.current }));
    await hall.refresh();
  }, [hall]);

  return { handed, busy, hand };
}
