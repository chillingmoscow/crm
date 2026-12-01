"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { unwrapAction, type ActionResult } from "@/lib/actions/result";
import { createCoalescer, pollInterval, PULSE_DEBOUNCE_MS, pulseKey, type PulseSection } from "@/lib/workstation/pulse";

import { BlockError, HomeSection, SectionLink } from "../../dashboard/_components/section";
import { RefreshFailedNotice, useAutoRefresh } from "../../people/payroll/_components/auto-refresh";
import { useStationPulse } from "./station-pulse";

/**
 * Данные блока главной станции: первая загрузка — с сервера (`initial`), дальше
 * блок перечитывает себя своим действием — когда растёт версия его разделов в пульсе
 * заведения (`sections`, пауза 300 мс, несколько событий — одно чтение), по `reload()`
 * после действия в блоке и запасным опросом: раз в минуту, при живой подписке — раз
 * в 3 минуты. Ошибка остаётся внутри блока: соседи работают.
 */
export type BlockState<T> = {
  /** null — первая загрузка не удалась и повтор пока тоже. */
  data: T | null;
  reload: () => Promise<void>;
  /** Правка из ответа действия блока — без перечитывания (`revalidatePath` не ждём). */
  update: (fn: (data: T) => T) => void;
  failed: boolean;
  updatedAt: Date;
  retry: () => Promise<void>;
  retrying: boolean;
};

export function useBlockData<T>(
  initial: ActionResult<T>,
  refresh: () => Promise<ActionResult<T>>,
  sections: readonly PulseSection[] = [],
): BlockState<T> {
  const [data, setData] = useState<T | null>(initial.ok ? initial.data : null);
  // Версия правок из действий: перечитывание, начатое до правки, своё
  // (уже устаревшее) чтение отбрасывает и не затирает ответ действия.
  const version = useRef(0);
  const reload = useCallback(async () => {
    const started = version.current;
    const next = unwrapAction(await refresh());
    if (version.current === started) setData(next);
  }, [refresh]);
  const update = useCallback((fn: (data: T) => T) => {
    version.current += 1;
    setData((d) => (d === null ? d : fn(d)));
  }, []);
  const pulse = useStationPulse();
  const { refresh: refreshNow, ...auto } = useAutoRefresh(reload, pollInterval(pulse?.live ?? false));
  usePulseReload(pulseKey(pulse?.versions ?? null, sections), refreshNow);
  return { data, reload, update, ...auto };
}

/**
 * Перечитать блок, когда меняется ключ версий его разделов. Первая версия — точка
 * отсчёта (данные пришли с сервера). Вкладка скрыта — чтение откладывается до показа.
 */
function usePulseReload(key: string | null, refresh: () => Promise<void>) {
  const refreshRef = useRef(refresh);
  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);
  const coalescer = useRef<ReturnType<typeof createCoalescer> | null>(null);
  const hiddenPending = useRef(false);
  useEffect(() => {
    const c = createCoalescer(() => refreshRef.current(), PULSE_DEBOUNCE_MS);
    coalescer.current = c;
    const onVisible = () => {
      if (document.visibilityState === "visible" && hiddenPending.current) {
        hiddenPending.current = false;
        c.trigger();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      c.dispose();
      coalescer.current = null;
    };
  }, []);
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (key === null) return;
    const prev = seen.current;
    seen.current = key;
    if (prev === null || prev === key) return;
    if (document.visibilityState === "visible") coalescer.current?.trigger();
    else hiddenPending.current = true;
  }, [key]);
}

/**
 * Карточка блока: заголовок, справа «Все … →». Нет данных (первая загрузка не
 * удалась) — «Не удалось загрузить …» со своей кнопкой повтора; данные есть, а
 * обновление упало — над ними отметка, на какое время они показаны.
 */
export function BlockFrame<T>({
  title,
  what,
  link,
  state,
  className,
  children,
}: {
  title: string;
  /** «Не удалось загрузить резервы». */
  what: string;
  link?: { href: string; label: string };
  state: BlockState<T>;
  className?: string;
  children: (data: T) => ReactNode;
}) {
  const { data, failed, updatedAt, retry, retrying } = state;
  return (
    <HomeSection
      title={title}
      className={className}
      action={link ? <SectionLink href={link.href} label={link.label} /> : undefined}
    >
      {data === null ? (
        <BlockError what={what} onRetry={() => void retry()} retrying={retrying} />
      ) : (
        <>
          {failed ? (
            <RefreshFailedNotice
              className="mb-3"
              shown="Данные показаны"
              updatedAt={updatedAt}
              retry={() => void retry()}
              retrying={retrying}
            />
          ) : null}
          {children(data)}
        </>
      )}
    </HomeSection>
  );
}
