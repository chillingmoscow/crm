"use client";

import { cn } from "@/lib/utils";

export type QuickFilterOption<T extends string> = {
  value: T;
  label: string;
  /** Число рядом с подписью; ноль не показываем. */
  count?: number;
};

/**
 * Быстрые фильтры списка (design-system, «Быстрые фильтры»): один список, готовые выборки
 * одним нажатием — «Все», «Ждут проведения · 2», «Мои». Вид — как у чипа условий
 * (`TableControlPin`), но без меню: выбор сразу. Не вкладки: разделы страницы ими не делаем.
 */
export function QuickFilters<T extends string>({
  label,
  value,
  options,
  onChange,
  className,
}: {
  /** Название группы для читалок. */
  label: string;
  value: T;
  options: QuickFilterOption<T>[];
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={cn("flex flex-wrap items-center gap-2", className)}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(o.value)}
            className={cn(
              "touch-target inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active
                ? "border-brand/20 bg-brand/10 text-brand hover:bg-brand/15"
                : "border-transparent bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            {o.label}
            {o.count ? <span className="font-medium tabular-nums">{o.count.toLocaleString("ru-RU")}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
