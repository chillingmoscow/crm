"use client";

import { useContext, useEffect, useId, useState } from "react";

import { FieldErrorContext } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { isAmountInvalid, parseAmountExpression } from "@/lib/format/amount-expression";
import { cn } from "@/lib/utils";

type Props = {
  /** Current numeric value, or null when empty. */
  value: number | null;
  /**
   * Сумма из поля; `null` — поле пустое; `NaN` — введено не число или расчёт не закончен
   * («1200+»). Форма хранит `NaN` как есть и с ним не сохраняет: `amountsError` из
   * `@/lib/format/amount-expression`.
   */
  onChange: (value: number | null) => void;
  /**
   * Currency code shown as suffix. Defaults to RUB. Display-only —
   * doesn't affect parsing.
   */
  currency?: string;
  /** When true, allows negative values. Default: false (positive only). */
  allowNegative?: boolean;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  /** Классы самого поля (кегль крупной суммы); высота поля остаётся общей. */
  inputClassName?: string;
  id?: string;
  name?: string;
  /** Accessibility label for the field. */
  "aria-label"?: string;
  /** Связь с подсказкой и ошибкой, которые рисует `Field`. */
  "aria-describedby"?: string;
  /** Ошибка значения: красная рамка поля (DS «Поля формы»). */
  "aria-invalid"?: boolean;
};

const CURRENCY_SUFFIX: Record<string, string> = {
  RUB: "₽",
  USD: "$",
  EUR: "€",
};

/**
 * Поле суммы. Принимает запятую и точку, вне ввода показывает разряды через
 * неразрывный пробел. Принимает и простой расчёт («1200+350»): итог виден в
 * подсказке под полем и заменяет расчёт при уходе из поля.
 *
 * Если суммы из текста не вышло, наружу уходит `NaN`, а текст остаётся в поле
 * с ошибкой — и при уходе, и по Enter. Поэтому форма узнаёт о нём сразу, а не
 * после потери фокуса, и не путает с пустым полем.
 */
export function AmountInput({
  value,
  onChange,
  currency = "RUB",
  allowNegative = false,
  placeholder = "0",
  disabled,
  className,
  inputClassName,
  id,
  name,
  ...rest
}: Props) {
  const [text, setText] = useState<string>(formatForDisplay(value));
  const [focused, setFocused] = useState(false);
  // Enter отправляет форму, не уводя фокус: ошибку показываем сразу.
  const [submitted, setSubmitted] = useState(false);
  // Escape сначала убирает подсказку с итогом и только потом закрывает панель.
  const [totalHidden, setTotalHidden] = useState(false);
  const errorId = useId();
  const fieldHasError = useContext(FieldErrorContext);

  // When `value` changes from the outside (e.g. form reset), re-sync the
  // display unless the user is currently editing the field. Непрочитанный
  // текст не стираем: его должен поправить человек.
  useEffect(() => {
    if (!focused && !isAmountInvalid(value)) setText(formatForDisplay(value));
  }, [value, focused]);

  const parsed = parseAmountExpression(text, allowNegative);
  const total =
    focused && !totalHidden && parsed.expression && !parsed.error ? parsed.value : null;
  const invalid = isAmountInvalid(value) && (!focused || submitted);
  // Ошибку формы («Укажите сумму больше нуля») пишет `Field` — вторую не добавляем.
  const error = invalid && !fieldHasError ? (parsed.error ?? "Введите сумму числом") : null;
  const describedBy =
    [rest["aria-describedby"], error ? errorId : null].filter(Boolean).join(" ") || undefined;
  const totalText = total === null ? null : `= ${formatForDisplay(total)}`;

  return (
    <div className={className}>
      {/* Подсказка рисуется порталом: не закрывает ввод в узком поле, не сдвигает
          форму и не обрезается списком с прокруткой. */}
      <TooltipProvider>
        <Tooltip open={totalText !== null}>
          <TooltipTrigger asChild>
            <div className="relative">
              <Input
                id={id}
                name={name}
                inputMode="decimal"
                type="text"
                value={text}
                onChange={(e) => {
                  const raw = e.target.value;
                  setText(raw);
                  setSubmitted(false);
                  setTotalHidden(false);
                  onChange(parseAmountExpression(raw, allowNegative).value);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") setSubmitted(true);
                }}
                onFocus={(e) => {
                  setFocused(true);
                  setSubmitted(false);
                  setTotalHidden(false);
                  // Незаконченный расчёт дописывают, а не вводят заново. Ошибка видна, пока текст
                  // не поправили: форма сама возвращает сюда фокус после «Сохранить».
                  if (isAmountInvalid(value)) {
                    setSubmitted(true);
                    return;
                  }
                  // Show the raw machine value on focus so editing is easy.
                  if (value !== null) setText(String(value));
                  // Caret to end after we replace the text.
                  requestAnimationFrame(() => e.target.select());
                }}
                onBlur={() => {
                  setFocused(false);
                  if (!isAmountInvalid(value)) setText(formatForDisplay(value));
                  // Текст уже годится, а у формы ещё ошибка: поле смонтировали заново пустым.
                  else if (!parsed.error) onChange(parsed.value);
                }}
                placeholder={placeholder}
                disabled={disabled}
                className={cn("pr-8 text-right tabular-nums", inputClassName)}
                aria-label={rest["aria-label"]}
                aria-describedby={describedBy}
                aria-invalid={rest["aria-invalid"] || invalid || undefined}
              />
              <span className="absolute inset-y-0 right-3 flex items-center text-sm text-muted-foreground pointer-events-none">
                {CURRENCY_SUFFIX[currency] ?? currency}
              </span>
            </div>
          </TooltipTrigger>
          <TooltipContent
            side="bottom"
            align="end"
            className="pointer-events-none tabular-nums"
            onEscapeKeyDown={() => setTotalHidden(true)}
          >
            {totalText}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <span aria-live="polite" className="sr-only">
        {totalText}
      </span>
      {error && (
        <p id={errorId} role="alert" className="mt-2 text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function formatForDisplay(value: number | null): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "";
  // Russian locale: NBSP thousands, comma decimal, up to 2 fractional digits.
  return value.toLocaleString("ru-RU", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}
