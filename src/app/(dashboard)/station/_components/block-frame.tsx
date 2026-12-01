"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { unwrapAction, type ActionResult } from "@/lib/actions/result";
import { createCoalescer, POLL_MS, PULSE_DEBOUNCE_MS, pulseConcerns, type PulseSection } from "@/lib/workstation/pulse";

import { BlockError, HomeSection, SectionLink } from "../../dashboard/_components/section";
import { RefreshFailedNotice } from "../../people/payroll/_components/auto-refresh";
import { useStationPulse } from "./station-pulse";

/**
 * Данные блока главной станции: первая загрузка — с сервера (`initial`), дальше
 * блок перечитывает себя своим действием — по пульсу заведения для своих разделов
 * (`sections`) и на каждое (пере)подключение пульса, по `refreshSoon()` (событие
 * станции), по `reload()`/«Повторить» и запасным опросом раз в минуту, пока вкладка
 * видна. Все поводы идут через один шлюз: параллельно два чтения не идут, события
 * подряд сливаются в одно (пауза 300 мс). Ошибка остаётся внутри блока: соседи работают.
 */
export type BlockState<T> = {
  /** null — первая загрузка не удалась и повтор пока тоже. */
  data: T | null;
  /** Перечитать сейчас (через общий шлюз). */
  reload: () => Promise<void>;
  /** Перечитать вскоре: события подряд — одно чтение. */
  refreshSoon: () => void;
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
  const [updatedAt, setUpdatedAt] = useState(() => new Date());
  const [failed, setFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  // Версия правок из действий: перечитывание, начатое до правки, своё
  // (уже устаревшее) чтение отбрасывает и не затирает ответ действия.
  const version = useRef(0);
  const readOnce = useCallback(async () => {
    const started = version.current;
    try {
      const next = unwrapAction(await refresh());
      if (version.current === started) setData(next);
      setUpdatedAt(new Date());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [refresh]);
  const readRef = useRef(readOnce);
  useEffect(() => {
    readRef.current = readOnce;
  }, [readOnce]);

  // Один шлюз на все поводы. Вкладка скрыта — событие откладывается до показа.
  const gate = useRef<ReturnType<typeof createCoalescer> | null>(null);
  const hiddenPending = useRef(false);
  useEffect(() => {
    const g = createCoalescer(() => readRef.current(), PULSE_DEBOUNCE_MS);
    gate.current = g;
    const visible = () => document.visibilityState === "visible";
    const poll = window.setInterval(() => {
      if (visible()) void g.now();
    }, POLL_MS);
    const onVisible = () => {
      if (visible() && hiddenPending.current) {
        hiddenPending.current = false;
        g.trigger();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
      g.dispose();
      gate.current = null;
    };
  }, []);

  const refreshSoon = useCallback(() => {
    if (document.visibilityState === "visible") gate.current?.trigger();
    else hiddenPending.current = true;
  }, []);
  const reload = useCallback(() => gate.current?.now() ?? Promise.resolve(), []);
  const retry = useCallback(async () => {
    setRetrying(true);
    await reload();
    setRetrying(false);
  }, [reload]);
  const update = useCallback((fn: (data: T) => T) => {
    version.current += 1;
    setData((d) => (d === null ? d : fn(d)));
  }, []);

  const pulse = useStationPulse();
  const sectionsKey = sections.join(",");
  useEffect(() => {
    if (!pulse) return;
    const deps = sectionsKey ? (sectionsKey.split(",") as PulseSection[]) : [];
    return pulse.listen((section) => {
      if (pulseConcerns(section, deps)) refreshSoon();
    });
  }, [pulse, sectionsKey, refreshSoon]);

  return { data, reload, refreshSoon, update, failed, updatedAt, retry, retrying };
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
