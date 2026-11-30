"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { loadHallDay } from "@/app/(dashboard)/crm/hall/_components/hall-actions";
import { addDays } from "@/lib/sales/time";
import { unwrapAction, type ActionResult } from "@/lib/actions/result";
import { createClient } from "@/lib/supabase/client";
import { mapHallDay, sameHallDay, type HallDay } from "./map";
import { businessDate } from "./time";
import { randomUuid } from "./uuid";

/** Опрос, пока живой канал не подключён, упал или последнее чтение не удалось. */
const POLL_MS = 20_000;
/**
 * Опрос и при живом канале: канал несёт только брони, а столы и залы
 * («не используется сегодня», новый стол) меняются в карточке заведения.
 */
const SLOW_POLL_MS = 60_000;
/** Пачку событий одной команды (бронь + её столы) перечитываем одним запросом. */
const DEBOUNCE_MS = 250;
/**
 * Сколько живёт день в кэше: в пределах этого срока стрелки показывают его сразу,
 * а свежая копия догружается следом (через доли секунды поправит, если что-то
 * поменялось). Поэтому события канала и свои команды кэш не сбрасывают.
 */
const CACHE_MS = 120_000;
/** Больше дней в кэше не держим: листать месяц стрелками — не повод копить память. */
const CACHE_MAX = 14;

export type HallDayState = {
  /** День на экране. Пока грузится другой день, здесь прежний, а `loading` = true. */
  day: HallDay;
  /** «Сейчас» в минутах рабочего дня `day` (целые); тикает от времени сервера. */
  nowMin: number;
  /** Рабочая дата «сегодня» по часам сервера — для кнопки «Сегодня». */
  today: string;
  /**
   * Сервер отдал день другого заведения (его сменили в другой вкладке): экран
   * остаётся на прежних данных, команды закрыты — нужно обновить страницу.
   */
  venueChanged: boolean;
  loading: boolean;
  /**
   * Последнее чтение не удалось: на экране данные на `updatedAt` — если
   * `day.businessDate` отличается от выбранного дня, это прежний день.
   */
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

/**
 * День зала с живым обновлением.
 *
 * - Первая отрисовка — данные и «сейчас» с сервера (`initial`); часы клиента
 *   только отсчитывают время от серверного ответа, поэтому разметка сервера и
 *   браузера совпадает.
 * - Другие устройства: подписка Supabase Realtime на брони заведения (RLS
 *   режет чужие строки); на событие — только `loadHallDay`, без записи в базу
 *   (урок `kb_threads_realtime_writeback_loop`). Пока канал не подключён или
 *   упал, и пока последнее чтение не удалось — опрос раз в 20 с на видимой
 *   вкладке; при живом канале — раз в минуту (столы и залы в канал не
 *   входят). После подключения и при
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
  const [venueChanged, setVenueChanged] = useState(false);
  // День, который не удалось загрузить: экран перестаёт «грузиться» и показывает
  // ошибку с повтором, а не висит приглушённым.
  const [failedDate, setFailedDate] = useState<string | null>(null);
  const staleRef = useRef(false);
  staleRef.current = stale;
  // Время последнего удачного чтения — в ref: оно меняется на каждом опросе, а нужно
  // только в плашке «не удалось обновить» (её показывает смена `stale`).
  const updatedAt = useRef(Date.parse(initial.now));
  const clock = useRef<Clock>(clockOf(initial, Date.parse(initial.now)));
  // Без выбранной даты экран идёт за «сегодня»: утром, на смене рабочего дня, сам откроет новый.
  const wanted = date ?? today;
  const dateRef = useRef(wanted);
  dateRef.current = wanted;
  const seq = useRef(0);
  // Загруженные и подгруженные заранее дни (ключ — рабочая дата): стрелки «вчера /
  // завтра» показывают день сразу, без ожидания сервера.
  const cache = useRef(new Map<string, { day: HallDay; at: number }>());
  const inFlight = useRef<Promise<void> | null>(null);
  const again = useRef(false);

  const supabase = useMemo(() => createClient(), []);
  const remember = useCallback((d: HallDay) => {
    const map = cache.current;
    map.delete(d.businessDate);
    map.set(d.businessDate, { day: d, at: Date.now() });
    while (map.size > CACHE_MAX) map.delete(map.keys().next().value as string);
  }, []);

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
      // Активное заведение сервер берёт из профиля: сменили в другой вкладке — день
      // чужого заведения под каналом и столами этого не показываем.
      if (next.venueId && next.venueId !== venueId) {
        setVenueChanged(true);
        return;
      }
      remember(next);
      clock.current = clockOf(next, Date.now());
      setDay((prev) => (sameHallDay(prev, next) ? prev : next));
      setStale(false);
      setFailedDate(null);
      updatedAt.current = Date.now();
      const c = clock.current;
      setNowMin(minuteAt(c, c.at));
    } catch {
      if (id !== seq.current) return;
      setStale(true);
      setFailedDate(wanted);
    }
  }, [venueId, remember]);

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
  // Отсчёт от серверного «сейчас» начинается с гидратации, поэтому отстаёт на
  // время рендера, сети и гидратации (обычно 1–3 с) — при минутной точности
  // это не видно. Сразу после подключения канала (SUBSCRIBED) день
  // перечитывается и часы переставляются по свежему ответу (ошибка — только
  // задержка ответа действия); без канала то же делает опрос через 20 с.
  // Отметку времени ответа страницы не берём: при переходе внутри приложения
  // навигационная запись браузера относится к первой загрузке, а не к этой.
  useEffect(() => {
    clock.current = { ...clock.current, at: Date.now() };
  }, []);
  useEffect(() => {
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [tick]);

  // Другой день — загрузить. Прежний день остаётся на экране до ответа.
  // Ушли с дня, который не открылся, обратно на показанный — перечитать, чтобы снять ошибку.
  // Есть копия в кэше — сразу показать её, а настоящую догрузить следом.
  useEffect(() => {
    if (wanted === day.businessDate && (failedDate === null || failedDate === wanted)) return;
    const hit = cache.current.get(wanted);
    if (hit && Date.now() - hit.at < CACHE_MS && (!hit.day.venueId || hit.day.venueId === venueId)) {
      // Часы — от того же ответа: «сейчас» в копии отсчитано от её времени, не от прежнего дня.
      clock.current = clockOf(hit.day, hit.at);
      setNowMin(minuteAt(clock.current, Date.now()));
      setDay(hit.day);
      setFailedDate(null);
    }
    void refresh();
  }, [wanted, day.businessDate, failedDate, refresh, venueId]);

  // Открыли день — в фоне подгрузить вчера и завтра: стрелки переключат без ожидания.
  // Читаем браузерным клиентом, а не серверным действием: действия из браузера идут
  // по одному, и фоновая подгрузка задержала бы «Пришли» или «Сохранить» хостес.
  useEffect(() => {
    const shown = day.businessDate;
    const timer = window.setTimeout(() => {
      for (const d of [addDays(shown, -1), addDays(shown, 1)]) {
        const hit = cache.current.get(d);
        if (hit && Date.now() - hit.at < CACHE_MS) continue;
        void Promise.resolve(supabase.rpc("crm_hall_day", { p_venue: venueId, p_date: d })).then(({ data, error }) => {
          if (error || !data) return;
          const next = mapHallDay(data);
          if (!next.venueId || next.venueId === venueId) remember(next);
        }).catch(() => {});
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [day.businessDate, venueId, supabase, remember]);

  // Сервер прислал свежую разметку (router.refresh, переход с тем же днём) — принять её.
  useEffect(() => {
    if (initial.businessDate !== dateRef.current) return;
    clock.current = clockOf(initial, Date.now());
    setDay((prev) => (sameHallDay(prev, initial) ? prev : initial));
  }, [initial]);

  useEffect(() => {
    let live = false;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (disposed) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void refresh(), DEBOUNCE_MS);
    };
    // Своя тема на каждую подписку: realtime-js на ту же тему отдаёт уже существующий
    // канал, а removeChannel прежнего ещё не закончился — новый эффект получил бы уходящий.
    // randomUuid — и без защищённого контекста (станция по http в сети заведения).
    const channel = supabase
      .channel(`hall:${venueId}:${randomUuid()}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "reservations", filter: `venue_id=eq.${venueId}` },
        schedule,
      )
      .subscribe((status) => {
        if (disposed) return;
        if (status === "SUBSCRIBED") {
          live = true;
          schedule();
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          live = false;
        }
      });
    const visible = () => document.visibilityState === "visible";
    const poll = window.setInterval(() => {
      if ((!live || staleRef.current) && visible()) void refresh();
    }, POLL_MS);
    const slowPoll = window.setInterval(() => {
      if (live && !staleRef.current && visible()) void refresh();
    }, SLOW_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") schedule();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      window.clearInterval(poll);
      window.clearInterval(slowPoll);
      document.removeEventListener("visibilitychange", onVisible);
      void supabase.removeChannel(channel);
    };
  }, [supabase, venueId, refresh]);

  const loading = wanted !== day.businessDate && failedDate !== wanted;
  return useMemo(
    () => ({ day, nowMin, today, venueChanged, loading, stale, updatedAt: updatedAt.current, refresh, apply }),
    // updatedAt читается из ref: новое значение показывается вместе со сменой stale.
    [day, nowMin, today, venueChanged, loading, stale, refresh, apply],
  );
}
