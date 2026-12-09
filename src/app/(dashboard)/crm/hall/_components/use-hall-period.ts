"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { unwrapAction } from "@/lib/actions/result";
import { errorText } from "@/lib/actions/error-text";
import { within } from "@/lib/hall/live-reservation";
import type { HallDayReservation } from "@/lib/hall/map";
import type { HallPeriod } from "@/lib/hall/period";
import type { HallPeriodData } from "@/lib/hall/period-rows";
import { forgetDate, mergePeriod, periodWithDay, readStamps, staleDates, type PeriodStamps } from "@/lib/hall/period-stamps";
import { createClient } from "@/lib/supabase/client";
import { asLooseDb } from "@/lib/supabase/loose";
import { loadHallPeriod } from "./hall-actions";

/** Отметки дат не пришли за это время — читаем период целиком. */
const STAMPS_TIMEOUT_MS = 8_000;

export type PeriodState = {
  /** Резервы периода; пока период не загружен — прежние (если был другой) или null. */
  data: HallPeriodData | null;
  /** Данные уже относятся к этому периоду. */
  ready: boolean;
  /** Идёт чтение. */
  loading: boolean;
  failed: string | null;
  retry: () => void;
};

/**
 * Резервы периода «Списка» (`crm_hall_period`): серверным действием в состояние, а не через
 * `revalidatePath` — запись адреса (`?from=&to=`) во время действия отбрасывает его
 * обновление (см. «Запись адреса во время server action» в CLAUDE.md). Целиком период читается
 * при смене периода и «Повторить»; когда резервы заведения поменялись (`revision` из
 * `useHallDay`) — только даты с новой отметкой (`crm_hall_period_stamps`, браузерным клиентом:
 * очередь действий не занимает). Дата на экране (`live`) берётся из живого дня. Отметки не
 * получены — читается весь период. Устаревший ответ (период уже сменили) отбрасывается.
 */
export function useHallPeriod(
  period: HallPeriod | null,
  revision: number,
  venueId: string,
  live: { businessDate: string; reservations: HallDayReservation[] },
): PeriodState {
  const [data, setData] = useState<HallPeriodData | null>(null);
  // Копия для расчётов: в setData только готовые значения (функция-обновление при отложенных
  // обновлениях React выполнялась бы заново и каждый раз давала новый объект).
  const stored = useRef<HallPeriodData | null>(null);
  const put = useCallback((next: HallPeriodData) => {
    stored.current = next;
    setData(next);
  }, []);
  const [failed, setFailed] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const seq = useRef(0);
  // Отметки того, что уже прочитано; null — читать период целиком.
  const read = useRef<{ key: string; stamps: PeriodStamps } | null>(null);
  const supabase = useMemo(() => createClient(), []);
  const from = period?.from ?? null;
  const to = period?.to ?? null;
  const liveDate = live.businessDate;
  // День, который был на экране до этого запуска (пишется эффектом ниже).
  const shown = useRef(live);

  useEffect(() => {
    const n = ++seq.current;
    if (from === null || to === null) {
      setLoading(false);
      return;
    }
    const key = `${venueId}:${from}:${to}:${attempt}`;
    // Ушли с дня: «Список» берёт его с экрана, а не из старой копии, и затем перечитывает.
    const left = shown.current;
    if (left.businessDate !== liveDate && left.businessDate >= from && left.businessDate <= to) {
      if (stored.current) put(periodWithDay(stored.current, left.businessDate, left.reservations));
      if (read.current) read.current = { ...read.current, stamps: forgetDate(read.current.stamps, left.businessDate) };
    }
    const known = read.current?.key === key ? read.current.stamps : null;
    if (!known) setLoading(true);
    void (async () => {
      // Отметки — раньше данных: изменение между ними перечитается в следующий раз.
      const now = await within(
        Promise.resolve(asLooseDb(supabase).rpc("crm_hall_period_stamps", { p_venue: venueId, p_from: from, p_to: to })),
        STAMPS_TIMEOUT_MS,
      ).then((r) => (r.error ? null : ((r.data ?? {}) as PeriodStamps)), () => null);
      if (n !== seq.current) return;
      const dates = known && now ? staleDates(known, now, liveDate) : null;
      // Ничего не менялось (или только день на экране).
      if (dates && dates.length === 0) {
        setFailed(null);
        setLoading(false);
        return;
      }
      const lo = dates?.[0] ?? from;
      const hi = dates?.[dates.length - 1] ?? to;
      try {
        const part = unwrapAction(await loadHallPeriod(lo, hi));
        if (n !== seq.current) return;
        put(dates && stored.current ? mergePeriod(stored.current, part) : part);
        read.current = now ? { key, stamps: dates && known ? readStamps(known, now, lo, hi) : now } : null;
        setFailed(null);
        setLoading(false);
      } catch (e) {
        if (n !== seq.current) return;
        setFailed(errorText(e, "Не удалось загрузить резервы за период"));
        setLoading(false);
      }
    })();
  }, [from, to, revision, attempt, liveDate, venueId, supabase, put]);

  // Только запоминаем: писать отсюда в данные периода нельзя — эффект зациклится.
  useEffect(() => {
    shown.current = live;
  }, [live]);

  const retry = useCallback(() => setAttempt((x) => x + 1), []);
  const ready = data !== null && data.from === from && data.to === to;
  return { data, ready, loading, failed, retry };
}
