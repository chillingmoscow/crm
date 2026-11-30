"use client";

import { forwardRef } from "react";
import { Delete } from "lucide-react";
import { cn } from "@/lib/utils";
import styles from "./workstation.module.css";

export const PIN_LENGTH = 4;

/**
 * Четыре точки ПИНа. Заполненная — синяя и чуть крупнее; при отказе все
 * краснеют и встряхиваются. `gather` — сдвиги к центру экрана для анимации
 * входа (точки слетаются), `hidden` — точки уже слились в одну.
 */
export const PinDots = forwardRef<
  HTMLDivElement,
  {
    length: number;
    error: boolean;
    gather: { x: number; y: number }[] | null;
    hidden: boolean;
  }
>(function PinDots({ length, error, gather, hidden }, ref) {
  return (
    <div
      ref={ref}
      aria-hidden
      className={cn("relative mt-[22px] flex h-4 gap-[18px]", error && styles.shake)}
    >
      {Array.from({ length: PIN_LENGTH }, (_, i) => {
        const shift = gather?.[i];
        return (
          <div
            key={i}
            className={cn(
              styles.dot,
              "size-4 rounded-full",
              error ? "bg-destructive" : i < length ? "bg-brand" : "bg-border",
              hidden && "opacity-0",
            )}
            style={{
              transform: shift
                ? `translate(${shift.x}px, ${shift.y}px) scale(0.8)`
                : i < length
                  ? "scale(1.12)"
                  : undefined,
            }}
          />
        );
      })}
    </div>
  );
});

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "Backspace"] as const;

/**
 * Цифровая клавиатура 3×4 (кнопки 76×58). Кнопки не берут фокус: ввод с
 * физической клавиатуры ловит экран целиком, а нажатая клавиша на миг
 * подсвечивается и здесь (`pressed`).
 */
export function PinKeypad({
  pressed,
  disabled,
  onKey,
  className,
}: {
  pressed: string | null;
  disabled: boolean;
  onKey: (key: string) => void;
  className?: string;
}) {
  return (
    <div className={cn("mt-2 grid grid-cols-[repeat(3,76px)] gap-2.5", className)}>
      {KEYS.map((key, i) =>
        key === "" ? (
          <div key={i} aria-hidden />
        ) : (
          <button
            key={i}
            type="button"
            tabIndex={-1}
            disabled={disabled}
            aria-label={key === "Backspace" ? "Стереть" : key}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onKey(key)}
            className={cn(
              "grid h-[58px] select-none place-items-center rounded-xl border border-border bg-card text-[22px] font-medium tabular-nums",
              "transition-[transform,background-color] duration-150 hover:bg-muted disabled:cursor-default",
              pressed === key && "scale-[0.92] bg-brand/10 hover:bg-brand/10",
            )}
          >
            {key === "Backspace" ? <Delete className="size-[22px]" strokeWidth={1.75} aria-hidden /> : key}
          </button>
        ),
      )}
    </div>
  );
}
