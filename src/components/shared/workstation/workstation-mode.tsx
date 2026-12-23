"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";

import { STATION_RELEASES } from "@/content/station-news";
import { anyLayerOpen, isEditableTarget } from "@/lib/dom/editable-target";
import { unlockCheckInSound } from "@/lib/workstation/check-in-sound";
import { assumeOffline, isNetworkOffline, onReconnect, startNetworkWatch, useNetworkOffline } from "@/lib/workstation/network";
import { claimOfflineData } from "@/lib/workstation/offline-store";
import { forgetStationPages, pageCachedAt, registerStationWorker } from "@/lib/workstation/station-sw";
import type { TipNeed } from "@/lib/workstation/tips";
import { useVenuePulse, type VenuePulse } from "@/lib/workstation/use-venue-pulse";

import { CheckInDialog } from "./check-in-dialog";
import { StationCorner } from "./station-corner";
import { StationHallAlerts } from "./station-hall-alerts";
import { StationNews } from "./station-news";

/** Открытый вход рабочей станции: где мы и кто вошёл. */
export type WorkstationInfo = {
  stationName: string;
  venueName: string;
  /** Полное имя вошедшего. */
  userName: string;
  /** `profiles.avatar_url` вошедшего; `null` — инициалы. */
  avatarUrl: string | null;
  /** Кто вошёл: счётчик подсказок «А вы знали?» на этом компьютере — свой у каждого. */
  userId: string;
  /** Включённые блоки главной и права вошедшего — какие подсказки «А вы знали?» уместны. */
  tipFeatures: TipNeed[];
  /** Заведение станции. */
  venueId: string;
  /** Напоминания «Резервов» (кальян к приходу): показ — `crm.view_reservations`, «Передал(а)» — `crm.manage_reservations`. */
  hallAlerts: { view: boolean; ack: boolean };
  /** У вошедшего не подключён Telegram: напомнить сделать это с телефона. */
  remindTelegram: boolean;
};

const WorkstationModeContext = createContext<WorkstationInfo | null>(null);

/** Перезагрузка страницы из сохранённой копии, когда вернулась связь, — не чаще раза в минуту. */
const RELOAD_GAP_MS = 60_000;
const RELOAD_KEY = "station-offline-reload";

/**
 * Станция без интернета (только просмотр): наблюдение за связью, service worker
 * (файлы сборки и последние страницы «Главной» и «Резервов»), снимки данных —
 * только вошедшего. Страница открыта из сохранённой копии — сразу «нет связи»;
 * связь вернулась — такая страница перезагружается с сервера (копия могла
 * устареть вместе с версией приложения), обычная — перечитывает данные сама.
 */
function useStationOffline(userId: string | null): void {
  const station = userId !== null;
  useEffect(() => {
    if (!station) {
      forgetStationPages();
      return;
    }
    const stop = startNetworkWatch();
    let fromCache = false;
    void pageCachedAt().then((at) => {
      if (at === null) return;
      fromCache = true;
      assumeOffline();
    });
    const off = onReconnect(() => {
      if (!fromCache) return;
      let last = 0;
      try {
        last = Number(sessionStorage.getItem(RELOAD_KEY)) || 0;
      } catch {
        // без sessionStorage — просто без защиты от частых перезагрузок
      }
      if (Date.now() - last < RELOAD_GAP_MS) return;
      try {
        sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
      } catch {
        // см. выше
      }
      window.location.reload();
    });
    return () => {
      off();
      stop();
    };
  }, [station]);

  useEffect(() => {
    if (!userId) return;
    void claimOfflineData(userId);
    void registerStationWorker(userId);
  }, [userId]);
}
const CheckInContext = createContext<((firstDigit?: string) => void) | null>(null);
const StationPulseContext = createContext<VenuePulse | null>(null);
const NewsContext = createContext<(() => void) | null>(null);

/**
 * Сессия рабочей станции для глубоких частей оболочки (меню, колокольчик,
 * верхняя панель), до которых проп из dashboard-layout не дотянуть.
 *
 * На станции здесь же:
 * - ПИН с клавиатуры: цифра, нажатая не в поле ввода и без открытого окна или
 *   меню, открывает «Отметить приход» с этой цифрой (ничего нажимать не нужно);
 * - звук отметки будится на первом нажатии (политика автозапуска браузера);
 * - угол экрана — напоминания «Резервов» (`StationHallAlerts`), под ними подсказка
 *   «Наберите свой ПИН» и «А вы знали?» (`StationCorner`);
 * - «Что нового» после входа по ПИНу и из меню (`StationNews`, `useOpenStationNews`);
 * - одна подписка на пульс заведения на всю станцию (`useStationVenuePulse`): realtime-js
 *   отдаёт на одну тему один канал, вторая подписка на ту же тему его бы делила и,
 *   отписавшись, закрыла бы у первой.
 */
export function WorkstationModeProvider({
  value,
  children,
}: {
  value: WorkstationInfo | null;
  children: ReactNode;
}) {
  // Окно «Отметить приход» живёт здесь, над меню: на телефоне меню (выезжающая
  // панель) закрывается при открытии окна и не уносит его с собой.
  const [checkIn, setCheckIn] = useState({ open: false, session: 0, firstDigit: "" });
  // Без связи отметиться нельзя: окно не открываем, говорим почему (не чаще раза в 5 с).
  const offlineToastAt = useRef(0);
  const openCheckIn = useCallback((firstDigit?: string) => {
    if (isNetworkOffline()) {
      if (Date.now() - offlineToastAt.current > 5_000) {
        offlineToastAt.current = Date.now();
        toast.warning("Нет интернета — отметить приход сейчас нельзя");
      }
      return;
    }
    setCheckIn((c) => ({ open: true, session: c.session + 1, firstDigit: typeof firstDigit === "string" ? firstDigit : "" }));
  }, []);
  const onOpenChange = useCallback((open: boolean) => setCheckIn((c) => ({ ...c, open })), []);
  const station = value !== null;
  const [newsRequest, setNewsRequest] = useState(0);
  const openNews = useCallback(() => setNewsRequest((n) => n + 1), []);
  useStationOffline(value?.userId ?? null);
  const pulse = useVenuePulse(value?.venueId ?? null);

  useEffect(() => {
    if (!station) return;
    return unlockCheckInSound();
  }, [station]);

  // ПИН с клавиатуры. На document — раньше обработчиков на window (горячие клавиши
  // «Резервов» видят defaultPrevented и цифру не берут). Окно отметки — role="dialog",
  // поэтому, пока оно открыто, цифры ловит только оно само.
  useEffect(() => {
    if (!station) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (!/^\d$/.test(e.key)) return;
      if (isEditableTarget(e.target) || isEditableTarget(document.activeElement) || anyLayerOpen()) return;
      e.preventDefault();
      openCheckIn(e.key);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [station, openCheckIn]);

  return (
    <WorkstationModeContext.Provider value={value}>
      <CheckInContext.Provider value={value ? openCheckIn : null}>
        <StationPulseContext.Provider value={value ? pulse : null}>
        <NewsContext.Provider value={value && STATION_RELEASES.length ? openNews : null}>
          {children}
          {value && (
            <>
              <CheckInDialog
                open={checkIn.open}
                session={checkIn.session}
                firstDigit={checkIn.firstDigit}
                onOpenChange={onOpenChange}
              />
              {/* Вошёл другой человек — его окно с чистого листа. */}
              <StationNews key={`news:${value.userId}`} request={newsRequest} onCheckIn={openCheckIn} />
              {/* Правый нижний угол: напоминания стопкой, под ними — подсказки. */}
              <div className="pointer-events-none fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] right-[calc(1rem+env(safe-area-inset-right))] z-40 flex w-[320px] max-w-[calc(100vw-2rem)] flex-col items-end gap-2">
                {value.hallAlerts.view && (
                  <StationHallAlerts key={`alerts:${value.userId}`} canAck={value.hallAlerts.ack} hidden={checkIn.open} />
                )}
                {/* Вошёл другой человек — его подсказки и его счётчик с чистого листа. */}
                <StationCorner key={value.userId} userId={value.userId} features={value.tipFeatures} checkInOpen={checkIn.open} />
              </div>
            </>
          )}
        </NewsContext.Provider>
        </StationPulseContext.Provider>
      </CheckInContext.Provider>
    </WorkstationModeContext.Provider>
  );
}

/** Станция без связи с сервером: данные — из сохранённого, действия выключены. Не станция — всегда `false`. */
export function useStationNetworkOffline(): boolean {
  return useNetworkOffline(useContext(WorkstationModeContext) !== null);
}

/** Пульс заведения станции (одна подписка на всю станцию); `null` — обычный вход. */
export function useStationVenuePulse(): VenuePulse | null {
  return useContext(StationPulseContext);
}

/** `true` — открыт вход рабочей станции: только её разделы. */
export function useWorkstationMode(): boolean {
  return useContext(WorkstationModeContext) !== null;
}

/** Станция и вошедший; `null` — обычный вход. */
export function useWorkstationInfo(): WorkstationInfo | null {
  return useContext(WorkstationModeContext);
}

/** Открыть «Отметить приход» (с первой цифрой ПИНа или пустым); `null` — не станция. */
export function useOpenCheckIn(): ((firstDigit?: string) => void) | null {
  return useContext(CheckInContext);
}

/** Открыть «Что нового»; `null` — не станция или обновлений нет. */
export function useOpenStationNews(): (() => void) | null {
  return useContext(NewsContext);
}
