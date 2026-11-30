"use client";

import { useEffect, useRef } from "react";
import { prefetchHallGuest } from "./hall-actions";
import { useHall } from "./hall-context";

/** Сколько курсор держится на имени, прежде чем начать загрузку карточки (проход мимо — не грузим). */
const HOVER_DELAY_MS = 120;

/**
 * Предзагрузка полной карточки гостя при наведении мышью на его имя: к нажатию
 * данные уже в пути, карточка открывается без ожидания. Без доступа к базе гостей — ничего.
 */
export function useGuestPrefetch(guestId: string | null | undefined) {
  const { venueId, canViewGuests } = useHall();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => cancel, []);
  if (!guestId || !canViewGuests) return {};
  const start = () => {
    cancel();
    timer.current = setTimeout(() => prefetchHallGuest(venueId, guestId), HOVER_DELAY_MS);
  };
  // Только наведение мышью: проход клавишей Tab по списку не грузит каждую карточку.
  return { onPointerEnter: start, onPointerLeave: cancel };
}
