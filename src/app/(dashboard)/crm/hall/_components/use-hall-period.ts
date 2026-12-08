"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { unwrapAction } from "@/lib/actions/result";
import { errorText } from "@/lib/actions/error-text";
import type { HallPeriod } from "@/lib/hall/period";
import type { HallPeriodData } from "@/lib/hall/period-rows";
import { loadHallPeriod } from "./hall-actions";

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
 * обновление (см. «Запись адреса во время server action» в CLAUDE.md). Перечитываются при
 * смене периода и когда резервы заведения поменялись на любую дату (`revision` из `useHallDay`).
 * Устаревший ответ (период уже сменили) отбрасывается.
 */
export function useHallPeriod(period: HallPeriod | null, revision: number): PeriodState {
  const [data, setData] = useState<HallPeriodData | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const seq = useRef(0);
  const from = period?.from ?? null;
  const to = period?.to ?? null;

  useEffect(() => {
    const n = ++seq.current;
    if (from === null || to === null) {
      setLoading(false);
      return;
    }
    setLoading(true);
    loadHallPeriod(from, to)
      .then((r) => {
        if (n !== seq.current) return;
        setData(unwrapAction(r));
        setFailed(null);
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (n !== seq.current) return;
        setFailed(errorText(e, "Не удалось загрузить резервы за период"));
        setLoading(false);
      });
  }, [from, to, revision, attempt]);

  const retry = useCallback(() => setAttempt((x) => x + 1), []);
  const ready = data !== null && data.from === from && data.to === to;
  return { data, ready, loading, failed, retry };
}
