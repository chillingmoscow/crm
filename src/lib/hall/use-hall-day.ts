"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { loadHallDay } from "@/app/(dashboard)/crm/hall/_components/hall-actions";
import { addDays } from "@/lib/sales/time";
import { unwrapAction, type ActionResult } from "@/lib/actions/result";
import { useStationVenuePulse } from "@/components/shared/workstation/workstation-mode";
import { createClient } from "@/lib/supabase/client";
import { useVenuePulse } from "@/lib/workstation/use-venue-pulse";
import { isNetworkOffline, onReconnect, reportNetworkFailure, useNetworkOffline } from "@/lib/workstation/network";
import { inSnapshotWindow, preferSnapshot, SNAPSHOT_WINDOW_REFRESH_MS, snapshotWindow } from "@/lib/workstation/offline";
import { pruneHallSnapshots, readHallSnapshot, saveHallSnapshot } from "@/lib/workstation/offline-store";
import { pageCachedAt } from "@/lib/workstation/station-sw";
import { changesHallRange, refreshesHallDay, type HallChange } from "./hall-changes";
import { within } from "./live-reservation";
import { keepGuestExtras, mapHallDay, sameHallDay, type HallDay } from "./map";
import { businessDate } from "./time";
import { randomUuid } from "./uuid";
import { createValueStore, type ValueStore } from "./value-store";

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
 * Период «Списка» — до 62 дней, пауза длиннее: своя команда, её строка в канале и пульс
 * приходят в пределах полсекунды — одно перечтение периода.
 */
const RANGE_DEBOUNCE_MS = 800;
/**
 * Сколько живёт день в кэше: в пределах этого срока стрелки показывают его сразу,
 * а свежая копия догружается следом (через доли секунды поправит, если что-то
 * поменялось). Поэтому события канала и свои команды кэш не сбрасывают.
 */
const CACHE_MS = 120_000;
/** Чтение дня без ответа — сбой. */
const LOAD_TIMEOUT_MS = 12_000;
/** Сколько кнопка ждёт перечитывания после записанной команды. */
const APPLY_WAIT_MS = 6_000;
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
  /**
   * Когда получены данные на экране (часы браузера, мс): чтение, снимок или
   * страница. Не состояние, а хранилище: время меняется на каждом опросе, а
   * читают его только плашки (`useHallUpdatedAt`) — зал без изменений не
   * перерисовывается.
   */
  updatedAt: ValueStore<number>;
  /**
   * Станция без связи с сервером: день — из последнего снимка в браузере
   * (`updatedAt` — его время), команды закрыты. У обычного входа всегда `false`.
   */
  offline: boolean;
  /**
   * Номер изменения резервов заведения на любую дату: растёт на событие резервов (канал,
   * пульс), после своей удачной команды, при переподключении и опросе без канала — не на
   * заказы кассы (`hall-changes.ts`). По нему «Список» за период перечитывает резервы.
   */
  rangeRevision: number;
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
 * - Рабочая станция (`station`): каждый удачно прочитанный день из окна
 *   «вчера — послезавтра» сохраняется снимком в браузере (окно целиком
 *   обновляется раз в 5 минут). Без связи день не читается, а берётся из
 *   снимка; связь вернулась — день перечитывается.
 */
export function useHallDay(initial: HallDay, date: string | null, venueId: string, station = false): HallDayState {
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
  // Пульс заведения (477): на станции — общая подписка станции, иначе своя. Несёт и то, что
  // канал таблиц не присылает: удаление открытого заказа Quick Resto и начало / конец сбоя
  // опроса кассы (486).
  const stationPulse = useStationVenuePulse();
  const ownPulse = useVenuePulse(stationPulse ? null : venueId);
  const pulseListen = (stationPulse ?? ownPulse).listen;
  // Когда получены данные на экране: плашки «не удалось обновить» и «нет интернета».
  const [updatedAt] = useState(() => createValueStore(Date.parse(initial.now)));
  const offline = useNetworkOffline(station);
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
  // Снимок дня для просмотра без связи — только на станции и только дни окна.
  const snapshot = useCallback((d: HallDay, savedAt: number) => {
    if (!station || (d.venueId && d.venueId !== venueId)) return;
    if (!inSnapshotWindow(d.businessDate, businessDate(d.now, d.timezone, d.dayStartHour))) return;
    void saveHallSnapshot(venueId, d, savedAt);
  }, [station, venueId]);

  const tick = useCallback(() => {
    const ms = Date.now();
    const c = clock.current;
    setNowMin(minuteAt(c, ms));
    setToday(businessDate(new Date(c.serverMs + ms - c.at).toISOString(), day.timezone, day.dayStartHour));
  }, [day.timezone, day.dayStartHour]);

  const load = useCallback(async () => {
    // Станция без связи не читает: день — из снимка (эффект ниже), связь вернётся — перечитаем.
    if (station && isNetworkOffline()) return;
    const wanted = dateRef.current;
    const id = ++seq.current;
    try {
      // Зависший ответ иначе держал бы все следующие чтения и кнопки: плашка «не удалось
      // обновить», следующее чтение — по расписанию.
      const next = unwrapAction(await within(loadHallDay(wanted), LOAD_TIMEOUT_MS));
      if (id !== seq.current || wanted !== dateRef.current) return;
      // Активное заведение сервер берёт из профиля: сменили в другой вкладке — день
      // чужого заведения под каналом и столами этого не показываем.
      if (next.venueId && next.venueId !== venueId) {
        setVenueChanged(true);
        return;
      }
      remember(next);
      const at = Date.now();
      snapshot(next, at);
      clock.current = clockOf(next, at);
      setDay((prev) => (sameHallDay(prev, next) ? prev : next));
      setStale(false);
      setFailedDate(null);
      updatedAt.set(at);
      const c = clock.current;
      setNowMin(minuteAt(c, c.at));
    } catch {
      if (station) reportNetworkFailure();
      if (id !== seq.current) return;
      setStale(true);
      setFailedDate(wanted);
    }
  }, [venueId, remember, snapshot, station, updatedAt]);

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

  // Изменения резервов на любую дату (для периода «Списка»): пачка событий одной
  // команды (своя команда, её строка в канале, пульс) — одно перечтение периода.
  const [rangeRevision, setRangeRevision] = useState(0);
  const rangeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const markRange = useCallback(() => {
    if (rangeTimer.current) clearTimeout(rangeTimer.current);
    rangeTimer.current = setTimeout(() => {
      rangeTimer.current = null;
      setRangeRevision((n) => n + 1);
    }, RANGE_DEBOUNCE_MS);
  }, []);
  useEffect(() => () => {
    if (rangeTimer.current) clearTimeout(rangeTimer.current);
  }, []);

  const apply = useCallback(async <T,>(result: ActionResult<T>): Promise<T> => {
    if (!result.ok) {
      void refresh();
      throw new Error(result.error);
    }
    if (changesHallRange({ kind: "command" })) markRange();
    // Команда уже записана: кнопка не ждёт перечитывания дольше нескольких секунд.
    await within(refresh(), APPLY_WAIT_MS).catch(() => {});
    return result.data;
  }, [refresh, markRange]);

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
          if (!next.venueId || next.venueId === venueId) {
            const full = keepGuestExtras(cache.current.get(d)?.day, next);
            remember(full);
            snapshot(full, Date.now());
          }
        }).catch(() => {});
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [day.businessDate, venueId, supabase, remember, snapshot]);

  // Станция: окно «вчера — послезавтра» целиком — снимками в браузер, раз в 5 минут
  // (открытый день сохраняется после каждого чтения). Старые снимки — выбросить.
  const todayRef = useRef(today);
  todayRef.current = today;
  const shownRef = useRef(day.businessDate);
  shownRef.current = day.businessDate;
  useEffect(() => {
    if (!station || offline) return;
    const run = () => {
      const t = todayRef.current;
      void pruneHallSnapshots(venueId, t, Date.now());
      for (const d of snapshotWindow(t)) {
        if (d === shownRef.current) continue;
        void Promise.resolve(supabase.rpc("crm_hall_day", { p_venue: venueId, p_date: d })).then(({ data, error }) => {
          if (error || !data) return;
          const next = mapHallDay(data);
          if (next.venueId && next.venueId !== venueId) return;
          const full = keepGuestExtras(cache.current.get(d)?.day, next);
          remember(full);
          snapshot(full, Date.now());
        }).catch(() => {});
      }
    };
    const first = window.setTimeout(run, 1_500);
    const every = window.setInterval(run, SNAPSHOT_WINDOW_REFRESH_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, [station, offline, venueId, supabase, remember, snapshot]);

  // Станция: страница с сервера — её день сразу в снимок; страница из сохранённой
  // копии (связи не было) — часы и «данные на» от времени копии, а не от загрузки.
  const initialRef = useRef(initial);
  useEffect(() => {
    if (!station) return;
    const first = initialRef.current;
    let gone = false;
    void pageCachedAt().then((at) => {
      if (gone) return;
      if (at === null) {
        snapshot(first, Date.now());
        return;
      }
      // День уже перечитан или взят из снимка — его часы не трогаем.
      if (updatedAt.get() !== Date.parse(first.now)) return;
      clock.current = clockOf(first, at);
      setNowMin(minuteAt(clock.current, Date.now()));
      updatedAt.set(at);
    });
    return () => {
      gone = true;
    };
  }, [station, snapshot, updatedAt]);

  // Станция без связи: выбранный день — из снимка, если он свежее показанного.
  // Снимка нет — «не удалось открыть этот день» (на экране остаётся прежний).
  useEffect(() => {
    if (!station || !offline) return;
    let gone = false;
    void readHallSnapshot(venueId, wanted).then((snap) => {
      if (gone || !isNetworkOffline() || dateRef.current !== wanted) return;
      const sameDay = shownRef.current === wanted;
      if (snap && preferSnapshot(snap.savedAt, sameDay ? updatedAt.get() : null, Date.now())) {
        clock.current = clockOf(snap.day, snap.savedAt);
        setNowMin(minuteAt(clock.current, Date.now()));
        setDay(snap.day);
        updatedAt.set(snap.savedAt);
        setStale(false);
        setFailedDate(null);
      } else if (sameDay) {
        setStale(false);
        setFailedDate(null);
      } else {
        setFailedDate(wanted);
      }
    });
    return () => {
      gone = true;
    };
  }, [station, offline, wanted, venueId, updatedAt]);

  // Связь вернулась — перечитать день.
  useEffect(() => {
    if (!station) return;
    return onReconnect(() => void refresh());
  }, [station, refresh]);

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
    const schedule = (change: HallChange) => {
      if (disposed) return;
      if (changesHallRange(change)) markRange();
      if (!refreshesHallDay(change)) return;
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
        () => schedule({ kind: "realtime", table: "reservations" }),
      )
      // Удаление резерва (484) приходит пульсом заведения (триггер 477 `station_pulse_del`):
      // DELETE с фильтром Realtime не присылает, а без фильтра слал бы удаления всех аккаунтов.
      // Открытые заказы Quick Resto («Занят по кассе», 486): новые и изменённые — здесь,
      // закрытые (удаление строки) — пульсом `orders` ниже.
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "venue_table_orders", filter: `venue_id=eq.${venueId}` },
        () => schedule({ kind: "realtime", table: "venue_table_orders" }),
      )
      .subscribe((status) => {
        if (disposed) return;
        if (status === "SUBSCRIBED") {
          live = true;
          schedule({ kind: "resync" });
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          live = false;
        }
      });
    const visible = () => document.visibilityState === "visible";
    const poll = window.setInterval(() => {
      if (!visible()) return;
      // Без живого канала изменения других дней приходят только опросом — и период тоже.
      if (!live) schedule({ kind: "resync" });
      else if (staleRef.current) void refresh();
    }, POLL_MS);
    const slowPoll = window.setInterval(() => {
      if (live && !staleRef.current && visible()) void refresh();
    }, SLOW_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") schedule({ kind: "resync" });
    };
    document.addEventListener("visibilitychange", onVisible);
    // Пульс разделов «Резервы» и заказов кассы (и «перечитать всё» после переподключения).
    const unlisten = pulseListen((section) => schedule({ kind: "pulse", section }));
    return () => {
      disposed = true;
      unlisten();
      if (timer) clearTimeout(timer);
      window.clearInterval(poll);
      window.clearInterval(slowPoll);
      document.removeEventListener("visibilitychange", onVisible);
      void supabase.removeChannel(channel);
    };
  }, [supabase, venueId, refresh, pulseListen, markRange]);

  const loading = wanted !== day.businessDate && failedDate !== wanted;
  return useMemo(
    () => ({ day, nowMin, today, venueChanged, loading, stale, updatedAt, offline, rangeRevision, refresh, apply }),
    [day, nowMin, today, venueChanged, loading, stale, updatedAt, offline, rangeRevision, refresh, apply],
  );
}

/** Время данных на экране «Резервов» — для плашек; перерисовывает только того, кто спросил. */
export function useHallUpdatedAt(store: ValueStore<number>): number {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
