"use client";

import { useCallback, useRef, useState, type ReactNode } from "react";

import { unwrapAction, type ActionResult } from "@/lib/actions/result";

import { BlockError, HomeSection, SectionLink } from "../../dashboard/_components/section";
import { RefreshFailedNotice, useAutoRefresh } from "../../people/payroll/_components/auto-refresh";

/** Блок обновляется сам раз в минуту, пока вкладка видна. */
export const BLOCK_REFRESH_MS = 60_000;

/**
 * Данные блока главной станции: первая загрузка — с сервера (`initial`), дальше
 * блок перечитывает себя своим действием — раз в минуту и по `reload()` после
 * действия в блоке. Ошибка остаётся внутри блока: соседи работают.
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

export function useBlockData<T>(initial: ActionResult<T>, refresh: () => Promise<ActionResult<T>>): BlockState<T> {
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
  const auto = useAutoRefresh(reload, BLOCK_REFRESH_MS);
  return { data, reload, update, ...auto };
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
