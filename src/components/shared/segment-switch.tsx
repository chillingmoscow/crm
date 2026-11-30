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
  className,
}: {
  value: T;
  /** `disabled` у варианта — его сейчас нельзя выбрать (подсказка — `tip`). */
  options: readonly { value: T; label: string; disabled?: boolean; tip?: string }[];
  onChange: (value: T) => void;
  ariaLabel: string;
  disabled?: boolean;
  /** Размер текста сегментов (по умолчанию — 14px, цифры моноширинные). */
  buttonClassName?: string;
  /** Обёртка: например, `flex w-full` с `flex-1` у сегментов — на всю ширину. */
  className?: string;
}) {
  return (
    <div role="group" aria-label={ariaLabel} className={cn("inline-flex h-9 items-center gap-1 rounded-md bg-muted/55 p-1", className)}>
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          aria-pressed={value === o.value}
          disabled={disabled || o.disabled}
          data-tip={o.tip}
          onClick={() => value !== o.value && onChange(o.value)}
          className={cn(
            "h-full whitespace-nowrap rounded-[6px] px-3 text-muted-foreground transition-colors duration-200 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none",
            o.disabled && "opacity-40",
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
