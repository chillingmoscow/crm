import type { ReactNode } from "react";

import type { CompareMode } from "@/lib/finance/dashboard-compare";

import { HomeCompare } from "./home-compare";

/**
 * Шапка главной: приветствие по времени суток («Доброе утро, Павел»), под
 * ним серым сегодняшняя дата («Пятница, 27 ноября») и, если есть, чем закончилась
 * последняя смена. Справа — с чем сравнивать показатели недели.
 */
export function HomeHeader({
  greeting,
  date,
  summary,
  compare,
}: {
  greeting: string;
  date: string;
  /** Строка о последней закрытой смене — своей `Suspense`, страницу не держит. */
  summary?: ReactNode;
  /** `null` — показателей недели нет, переключатель не нужен. */
  compare: CompareMode | null;
}) {
  return (
    <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
      <div className="min-w-0">
        <h1 className="text-[28px] font-bold leading-[1.2] tracking-[-0.5px] sm:text-[36px]">{greeting}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{date}</p>
        {summary}
      </div>
      {compare ? <HomeCompare value={compare} /> : null}
    </div>
  );
}
