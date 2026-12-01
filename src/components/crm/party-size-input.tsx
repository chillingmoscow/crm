"use client";

import { useState } from "react";
import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fieldFocusClass } from "@/components/ui/field-styles";
import { parsePartyInput } from "@/lib/hall/party";
import { cn } from "@/lib/utils";

/**
 * Число гостей: «−», число и «+». Число можно набрать с клавиатуры (банкет на 120
 * гостей кнопками не набрать): набранное сразу уходит в `onChange` в пределах 1…max
 * (`parsePartyInput`), стёртое или не число при уходе из поля возвращает прежнее значение.
 * Поле с рамкой, как обычное поле ввода: видно, что цифру можно набрать (на станции и
 * телефоне наведения нет). Шрифт 20px — на телефоне iOS не увеличивает страницу при фокусе.
 */
export function PartySizeInput({
  value,
  max,
  onChange,
  className,
}: {
  value: number;
  max: number;
  onChange: (value: number) => void;
  className?: string;
}) {
  // Пока поле в фокусе — набранный текст; иначе показываем значение.
  const [draft, setDraft] = useState<string | null>(null);
  const set = (n: number) => onChange(Math.min(Math.max(1, n), max));
  return (
    <div className={cn("flex items-center gap-1", className)}>
      <Button variant="outline" size="icon" aria-label="Меньше гостей" disabled={value <= 1} onClick={() => set(value - 1)}>
        <Minus />
      </Button>
      <input
        type="text"
        inputMode="numeric"
        autoComplete="off"
        aria-label="Сколько гостей"
        value={draft ?? String(value)}
        onFocus={(e) => {
          setDraft(String(value));
          e.currentTarget.select();
        }}
        onChange={(e) => {
          const text = e.target.value.replace(/\s/g, "").slice(0, 4);
          setDraft(text);
          const n = parsePartyInput(text, max);
          if (n !== null && n !== value) onChange(n);
        }}
        onBlur={() => setDraft(null)}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        className={cn("h-9 w-16 rounded-md border border-input bg-background text-center text-xl font-semibold tabular-nums", fieldFocusClass)}
      />
      <Button variant="outline" size="icon" aria-label="Больше гостей" disabled={value >= max} onClick={() => set(value + 1)}>
        <Plus />
      </Button>
    </div>
  );
}
