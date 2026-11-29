"use client";

import { cn } from "@/lib/utils";

/**
 * Чипы-сегменты (DS → «Вкладки»: переключение представлений без второго ряда
 * вкладок): один выбор из нескольких. Им сделаны `CompareSwitch` и панель
 * «Подобрать стол» в «Зале».
 */
export function SegmentSwitch<T extends string | number>({
  value,
  options,
  onChange,
  ariaLabel,
  disabled = false,
  buttonClassName = "text-sm tabular-nums",
}: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  ariaLabel: string;
  disabled?: boolean;
  /** Размер текста сегментов (по умолчанию — 14px, цифры моноширинные). */
  buttonClassName?: string;
}) {
  return (
    <div role="group" aria-label={ariaLabel} className="inline-flex h-9 items-center gap-1 rounded-md bg-muted/55 p-1">
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          aria-pressed={value === o.value}
          disabled={disabled}
          onClick={() => value !== o.value && onChange(o.value)}
          className={cn(
            "h-full whitespace-nowrap rounded-[6px] px-3 text-muted-foreground transition-colors duration-200 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none",
            buttonClassName,
            value === o.value && "bg-background text-brand shadow-sm hover:text-brand",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
