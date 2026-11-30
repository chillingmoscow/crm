"use client";

import { forwardRef } from "react";
import { cn } from "@/lib/utils";
import styles from "./workstation.module.css";

export const CODE_LENGTH = 6;

/**
 * Шесть клеток кода подключения (56×68). Заполненная клетка приподнимается,
 * текущая подсвечена. Ввод принимает прозрачное поле поверх клеток: оно
 * ловит цифры, Backspace и вставку, а на сенсорном экране открывает цифровую
 * клавиатуру. Логику ввода держит `ActivationScreen`.
 */
export const DigitCells = forwardRef<
  HTMLInputElement,
  {
    value: string;
    shake: boolean;
    disabled: boolean;
    onInput: (digits: string) => void;
    onPaste: (text: string) => void;
  }
>(function DigitCells({ value, shake, disabled, onInput, onPaste }, ref) {
  return (
    <div className="relative mt-7">
      <div className={cn("flex gap-2 min-[420px]:gap-2.5", shake && styles.shake)} aria-hidden>
        {Array.from({ length: CODE_LENGTH }, (_, i) => {
          const digit = value[i];
          const current = !disabled && i === value.length;
          return (
            <div
              key={i}
              className={cn(
                "grid h-[60px] w-12 place-items-center rounded-[10px] border-[1.5px] border-border bg-card text-[32px] font-semibold tabular-nums",
                "transition-[transform,border-color,box-shadow] duration-300 ease-[var(--ease-soft)] min-[420px]:h-[68px] min-[420px]:w-14",
                digit && "-translate-y-1 border-brand",
                current && "border-brand shadow-[0_0_0_3px_hsl(var(--brand)/0.15)]",
              )}
            >
              {digit ?? ""}
            </div>
          );
        })}
      </div>
      <input
        ref={ref}
        aria-label="Код подключения из шести цифр"
        className="absolute inset-0 h-full w-full cursor-default text-base opacity-0"
        inputMode="numeric"
        autoComplete="one-time-code"
        autoFocus
        spellCheck={false}
        value={value}
        readOnly={disabled}
        onChange={(e) => onInput(e.target.value.replace(/\D/g, "").slice(0, CODE_LENGTH))}
        onPaste={(e) => {
          e.preventDefault();
          onPaste(e.clipboardData.getData("text"));
        }}
        // Курсор всегда в конце: цифры добавляются и стираются только с конца.
        onSelect={(e) => {
          const el = e.currentTarget;
          const end = el.value.length;
          if (el.selectionStart !== end || el.selectionEnd !== end) el.setSelectionRange(end, end);
        }}
      />
    </div>
  );
});
