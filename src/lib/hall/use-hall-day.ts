"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { loadHallDay } from "@/app/(dashboard)/crm/hall/actions";
import { unwrapAction, type ActionResult } from "@/lib/actions/result";
import { createClient } from "@/lib/supabase/client";
import type { HallDay } from "./map";
import { businessDate } from "./time";

/** Опрос, пока живой канал не подключён или упал. */
const POLL_MS = 20_000;
/** Пачку событий одной команды (бронь + её столы) перечитываем одним запросом. */
const DEBOUNCE_MS = 250;

export type HallDayState = {
  /** День на экране. Пока грузится другой день, здесь прежний, а `loading` = true. */
  day: HallDay;
  /** «Сейчас» в минутах рабочего дня `day` (целые); тикает от времени сервера. */
  nowMin: number;
  /** Рабочая дата «сегодня» по часам сервера — для кнопки «Сегодня». */
  today: string;
  loading: boolean;
  /** Последнее обновление не удалось: на экране данные на `updatedAt`. */
  stale: boolean;
  updatedAt: number;
  /** Перечитать день сейчас. Ошибку не бросает — ставит `stale`. */
  refresh: () => Promise<void>;
  /**
   * Результат команды брони: вернёт данные или бросит ошибку с русским текстом;
   * в обоих случаях день перечитывается (после отказа «стол занят» экран
   * должен показать, кем).
   */
  apply: <T>(result: ActionResult<T>) => Promise<T>;
};

type Clock = { serverMs: number; baseMin: number; at: number };

function clockOf(day: HallDay, at: number): Clock {
  return { serverMs: Date.parse(day.now), baseMin: day.nowMin, at };
}

/** Минуты рабочего дня в момент `nowMs` по часам клиента, сдвинутым к серверу. */
function minuteAt(clock: Clock, nowMs: number): number {
  // `baseMin` — минута серверного «сейчас» без секунд; секунды и прошедшее
  // с ответа время добавляем сами (пояса сдвинуты на целые минуты).
  const seconds = ((clock.serverMs % 60_000) + 60_000) % 60_000;
  return Math.floor(clock.baseMin + (seconds + nowMs - clock.at) / 60_000);
}

function sameDay(a: HallDay, b: HallDay): boolean {
  const pick = (d: HallDay) => JSON.stringify([
    d.businessDate, d.halls, d.tables, d.reservations, d.canManage, d.canCancel, d.canSeeDetails,
  ]);
  return pick(a) === pick(b);
}

/**
 * День зала с живым обновлением.
 *
 * - Первая отрисовка — данные и «сейчас» с сервера (`initial`); часы клиента
 *   только отсчитывают время от серверного ответа, поэтому разметка сервера и
 *   браузера совпадает.
 * - Другие устройства: подписка Supabase Realtime на брони заведения (RLS
 *   режет чужие строки); на событие — только `loadHallDay`, без записи в базу
 *   (урок `kb_threads_realtime_writeback_loop`). Пока канал не подключён или
 *   упал — опрос раз в 20 с на видимой вкладке. После подключения и при
 *   возврате на вкладку день тихо перечитывается: так не теряются изменения
 *   между ответом сервера и подпиской.
 * - Смена `date` загружает другой день; ответ на устаревший запрос
 *   отбрасывается. `date = null` — «сегодня» по часам сервера: экран, открытый
 *   на ночь, утром сам переходит на новый рабочий день.
 */
export function useHallDay(initial: HallDay, date: string | null, venueId: string): HallDayState {
  const [day, setDay] = useState(initial);
  const [nowMin, setNowMin] = useState(initial.nowMin);
  const [today, setToday] = useState(() => businessDate(initial.now, initial.timezone, initial.dayStartHour));
  const [stale, setStale] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(() => Date.parse(initial.now));
  const clock = useRef<Clock>(clockOf(initial, Date.parse(initial.now)));
  // Без выбранной даты экран идёт за «сегодня»: утром, на смене рабочего дня, сам откроет новый.
  const wanted = date ?? today;
  const dateRef = useRef(wanted);
  dateRef.current = wanted;
  const seq = useRef(0);
  const inFlight = useRef<Promise<void> | null>(null);
  const again = useRef(false);

  const tick = useCallback(() => {
    const ms = Date.now();
    const c = clock.current;
    setNowMin(minuteAt(c, ms));
    setToday(businessDate(new Date(c.serverMs + ms - c.at).toISOString(), day.timezone, day.dayStartHour));
  }, [day.timezone, day.dayStartHour]);

  const load = useCallback(async () => {
    const wanted = dateRef.current;
    const id = ++seq.current;
    try {
      const next = unwrapAction(await loadHallDay(wanted));
      if (id !== seq.current || wanted !== dateRef.current) return;
      clock.current = clockOf(next, Date.now());
      setDay((prev) => (sameDay(prev, next) ? prev : next));
      setStale(false);
      setUpdatedAt(Date.now());
      const c = clock.current;
      setNowMin(minuteAt(c, c.at));
    } catch {
      if (id === seq.current) setStale(true);
    }
  }, []);

  // Запросы не наслаиваются: событие во время чтения — ещё одно чтение после.
  const refresh = useCallback(async () => {
    if (inFlight.current) {
      again.current = true;
      return inFlight.current;
    }
    const run = (async () => {
      do {
        again.current = false;
        await load();
      } while (again.current);
    })();
    inFlight.current = run;
    try {
      await run;
    } finally {
      inFlight.current = null;
    }
  }, [load]);

  const apply = useCallback(async <T,>(result: ActionResult<T>): Promise<T> => {
    if (!result.ok) {
      void refresh();
      throw new Error(result.error);
    }
    await refresh();
    return result.data;
  }, [refresh]);

  // Часы: проверяем раз в секунду, состояние меняется только на смене минуты.
  // Клиентское время отсчитываем от момента гидратации: до неё «сейчас» = ответ сервера.
  useEffect(() => {
    clock.current = { ...clock.current, at: Date.now() };
  }, []);
  useEffect(() => {
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [tick]);

  // Другой день — загрузить. Прежний день остаётся на экране до ответа.
  useEffect(() => {
    if (wanted !== day.businessDate) void refresh();
  }, [wanted, day.businessDate, refresh]);

  // Сервер прислал свежую разметку (router.refresh, переход с тем же днём) — принять её.
  useEffect(() => {
    if (initial.businessDate !== dateRef.current) return;
    clock.current = clockOf(initial, Date.now());
    setDay((prev) => (sameDay(prev, initial) ? prev : initial));
  }, [initial]);

  const supabase = useMemo(() => createClient(), []);
  useEffect(() => {
    let live = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void refresh(), DEBOUNCE_MS);
    };
    const channel = supabase
      .channel(`hall:${venueId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "reservations", filter: `venue_id=eq.${venueId}` },
        schedule,
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          live = true;
          schedule();
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          live = false;
        }
      });
    const poll = window.setInterval(() => {
      if (!live && document.visibilityState === "visible") void refresh();
    }, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") schedule();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      if (timer) clearTimeout(timer);
      window.clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
      void supabase.removeChannel(channel);
    };
  }, [supabase, venueId, refresh]);

  const loading = wanted !== day.businessDate;
  return useMemo(
    () => ({ day, nowMin, today, loading, stale, updatedAt, refresh, apply }),
    [day, nowMin, today, loading, stale, updatedAt, refresh, apply],
  );
}
