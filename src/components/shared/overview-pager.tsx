"use client";

import { useLayoutEffect, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type OverviewModule = { id: string; label: string; content: ReactNode };

/**
 * Блоки «Обзора» по одному, со стрелками и точками справа над блоком: обзор
 * из нескольких блоков подряд занимал весь экран, и до таблицы приходилось
 * листать. Листание по кругу; выбранный блок помнится в браузере
 * (`storageKey`). Один блок — без стрелок.
 */
export function OverviewPager({
  modules,
  storageKey,
}: {
  modules: OverviewModule[];
  storageKey: string;
}) {
  const [activeId, setActiveId] = useState<string | null>(null);
  useLayoutEffect(() => {
    setActiveId(window.localStorage.getItem(storageKey));
  }, [storageKey]);
  const index = Math.max(
    0,
    modules.findIndex((m) => m.id === activeId),
  );
  const active = modules[index];
  if (!active) return null;
  const go = (step: number) => {
    const next = modules[(index + step + modules.length) % modules.length];
    setActiveId(next.id);
    window.localStorage.setItem(storageKey, next.id);
  };
  return (
    <div className="min-w-0">
      {modules.length > 1 && (
        <div className="mb-2 flex items-center justify-end gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 text-muted-foreground"
            aria-label={`Предыдущий блок: ${modules[(index - 1 + modules.length) % modules.length].label}`}
            onClick={() => go(-1)}
          >
            <ChevronLeft className="size-4" />
          </Button>
          <div className="flex items-center gap-1.5 px-1" role="group" aria-label="Блоки обзора">
            {modules.map((m, i) => (
              <button
                key={m.id}
                type="button"
                aria-label={m.label}
                aria-current={i === index ? "true" : undefined}
                data-tip={m.label}
                className={cn(
                  "size-2 rounded-full transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                  i === index ? "bg-brand" : "bg-muted-foreground/30 hover:bg-muted-foreground/55",
                )}
                onClick={() => go(i - index)}
              />
            ))}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 text-muted-foreground"
            aria-label={`Следующий блок: ${modules[(index + 1) % modules.length].label}`}
            onClick={() => go(1)}
          >
            <ChevronRight className="size-4" />
          </Button>
        </div>
      )}
      {/* Скрытые блоки остаются смонтированными (рейтинг не грузится заново);
          показ из display:none перезапускает всплытие, как у итогов при смене
          вкладки. */}
      {modules.map((m) => (
        <div key={m.id} hidden={m.id !== active.id} className="motion-rise min-w-0">
          {m.content}
        </div>
      ))}
    </div>
  );
}
