import type { ReactNode } from "react";

import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

import s from "./kpi-tile.module.css";

/**
 * Плитка-цифра в верхнем ряду главной станции: «Оборот», «Чаевые», «Депозиты»,
 * «На смене». Та же карточка, что у блоков (`HomeSection`): рамка, `bg-card`,
 * всплывает после скелетона (`motion-rise`).
 */
export function KpiTile({
  label,
  value,
  hint,
  className,
  children,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  className?: string;
  /** Под подписью: полоска «На смене», отметка о сбое обновления. */
  children?: ReactNode;
}) {
  return (
    <section aria-label={label} className={cn(s.tile, "motion-rise min-w-0 rounded-lg border bg-card p-5", className)}>
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <strong className={s.value}>{value}</strong>
      {hint ? <p className="mt-1.5 truncate text-xs text-muted-foreground">{hint}</p> : null}
      {children}
    </section>
  );
}

export function KpiTileSkeleton({ label, className }: { label: string; className?: string }) {
  return (
    <section aria-label={label} aria-busy="true" className={cn("min-w-0 rounded-lg border bg-card p-5", className)}>
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <Skeleton className="mt-3 h-7 w-32" />
      <Skeleton className="mt-2.5 h-3 w-24" />
    </section>
  );
}

/**
 * Данные плиток показаны на момент последнего удачного обновления — тихая строка с повтором.
 * Время — по часам заведения (`timezone`), как всё на станции.
 */
export function KpiStale({
  updatedAt,
  timezone,
  retry,
  retrying,
}: {
  updatedAt: Date;
  timezone: string;
  retry: () => void;
  retrying: boolean;
}) {
  const time = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone }).format(
    updatedAt,
  );
  return (
    <p role="status" className="mt-2 text-xs text-amber-700 dark:text-amber-400">
      Не обновилось, данные на {time} ·{" "}
      <button
        type="button"
        disabled={retrying}
        onClick={retry}
        className="font-medium underline-offset-4 outline-none hover:underline focus-visible:underline disabled:opacity-50"
      >
        {retrying ? "повторяем…" : "повторить"}
      </button>
    </p>
  );
}
