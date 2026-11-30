"use client";

import { useCallback, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { unwrapAction, type ActionResult } from "@/lib/actions/result";

import { HomeSection, SectionLink } from "../../dashboard/_components/section";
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
  failed: boolean;
  updatedAt: Date;
  retry: () => Promise<void>;
  retrying: boolean;
};

export function useBlockData<T>(initial: ActionResult<T>, refresh: () => Promise<ActionResult<T>>): BlockState<T> {
  const [data, setData] = useState<T | null>(initial.ok ? initial.data : null);
  const reload = useCallback(async () => {
    setData(unwrapAction(await refresh()));
  }, [refresh]);
  const auto = useAutoRefresh(reload, BLOCK_REFRESH_MS);
  return { data, reload, ...auto };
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
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm"
        >
          Не удалось загрузить {what}
          <Button variant="outline" size="sm" className="min-w-28" disabled={retrying} onClick={() => void retry()}>
            {retrying ? "Повторяем…" : "Повторить"}
          </Button>
        </div>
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
