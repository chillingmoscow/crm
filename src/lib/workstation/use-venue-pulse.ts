"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { createClient } from "@/lib/supabase/client";

import { PULSE_EVENT, pulseSection, pulseTopic, type PulseSection } from "./pulse";

/** null — «перечитать всё»: подписка (пере)подключилась. */
export type PulseListener = (section: PulseSection | null) => void;

export type VenuePulse = {
  /** Подписка живая: события приходят. */
  live: boolean;
  /** Слушать пульс; возвращает отписку. */
  listen: (fn: PulseListener) => () => void;
};

// Тема broadcast-канала задана базой и одна на заведение, а realtime-js на ту же тему
// отдаёт уже существующий канал. Новая подписка ждёт, пока прежняя (размонтирование,
// StrictMode) уйдёт, — иначе получила бы уходящий канал.
const leaving = new Map<string, Promise<unknown>>();

/**
 * Подписка на пульс заведения — приватный broadcast-канал базы (миграция 476).
 * На каждое SUBSCRIBED (первое и после переподключения) слушатели получают null —
 * перечитать всё: правки, сделанные до подписки или без связи, могли пройти мимо.
 * Обработчик ничего не пишет в базу.
 */
export function useVenuePulse(venueId: string | null): VenuePulse {
  const supabase = useMemo(() => createClient(), []);
  const [live, setLive] = useState(false);
  const listeners = useRef(new Set<PulseListener>());
  const emit = useCallback((section: PulseSection | null) => {
    for (const fn of listeners.current) fn(section);
  }, []);

  useEffect(() => {
    if (!venueId) return;
    const topic = pulseTopic(venueId);
    let disposed = false;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    void (leaving.get(topic) ?? Promise.resolve()).then(() => {
      if (disposed) return;
      channel = supabase
        .channel(topic, { config: { private: true } })
        .on("broadcast", { event: PULSE_EVENT }, (message) => {
          const section = pulseSection(message);
          if (section && !disposed) emit(section);
        })
        .subscribe((status) => {
          if (disposed) return;
          if (status === "SUBSCRIBED") {
            setLive(true);
            emit(null);
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            setLive(false);
          }
        });
    });
    return () => {
      disposed = true;
      if (channel) {
        const done = supabase.removeChannel(channel).finally(() => {
          if (leaving.get(topic) === done) leaving.delete(topic);
        });
        leaving.set(topic, done);
      }
    };
  }, [supabase, venueId, emit]);

  const listen = useCallback((fn: PulseListener) => {
    listeners.current.add(fn);
    return () => {
      listeners.current.delete(fn);
    };
  }, []);

  return useMemo(() => ({ live, listen }), [live, listen]);
}
