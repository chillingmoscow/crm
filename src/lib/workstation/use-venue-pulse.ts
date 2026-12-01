"use client";

import { useEffect, useMemo, useState } from "react";

import { randomUuid } from "@/lib/hall/uuid";
import { createClient } from "@/lib/supabase/client";
import { asLooseDb } from "@/lib/supabase/loose";

import { mergePulse, parsePulse, ZERO_PULSE, type PulseVersions } from "./pulse";

export type VenuePulse = {
  /** null — строку пульса ещё не прочитали. */
  versions: PulseVersions | null;
  /** Подписка живая: события приходят, опрос можно реже. */
  live: boolean;
};

/**
 * Подписка на пульс заведения (`public.venue_pulse`, миграция 476): версии разделов.
 * На каждое (пере)подключение строка перечитывается — события, пропущенные без связи,
 * видны по выросшим версиям. Обработчик ничего не пишет в базу.
 */
export function useVenuePulse(venueId: string | null): VenuePulse {
  const supabase = useMemo(() => createClient(), []);
  const [versions, setVersions] = useState<PulseVersions | null>(null);
  const [live, setLive] = useState(false);

  useEffect(() => {
    if (!venueId) return;
    let disposed = false;
    const apply = (row: unknown) => {
      const next = parsePulse(row);
      if (next && !disposed) setVersions((prev) => mergePulse(prev, next));
    };
    const readRow = async () => {
      const { data, error } = await asLooseDb(supabase)
        .from<Record<string, unknown>>("venue_pulse")
        .select("reservations,tasks,attendance,payouts,sales")
        .eq("venue_id", venueId)
        .maybeSingle();
      // Строки нет — в разделах заведения ещё ничего не меняли.
      if (!error) apply(data ?? ZERO_PULSE);
    };
    // Своя тема на каждую подписку (как в use-hall-day): realtime-js на ту же тему отдаёт
    // уже существующий канал, а removeChannel прежнего мог ещё не закончиться.
    const channel = supabase
      .channel(`pulse:${venueId}:${randomUuid()}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "venue_pulse", filter: `venue_id=eq.${venueId}` },
        (payload) => apply(payload.new),
      )
      .subscribe((status) => {
        if (disposed) return;
        if (status === "SUBSCRIBED") {
          setLive(true);
          void readRow().catch(() => {});
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          setLive(false);
        }
      });
    return () => {
      disposed = true;
      void supabase.removeChannel(channel);
    };
  }, [supabase, venueId]);

  return useMemo(() => ({ versions, live }), [versions, live]);
}
