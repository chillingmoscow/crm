"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import { fieldFocusClass, fieldInvalidClass } from "@/components/ui/field-styles";
import { commitOnEnter, highlightFor, moveHighlight, typedInvalid } from "@/lib/ui/combobox-match";
import { cn } from "@/lib/utils";

export type TimeComboboxOption = { value: number; label: string; hint?: string };

/**
 * Поле с вариантами и свободным вводом: «Придут в», «Продолжительность».
 *
 * Фокус или клик открывает список, стрелки ходят по нему, Enter берёт
 * набранное (если `parse` его понял: «2310» → 23:10, «2,5» → 2 ч 30 мин)
 * или подсвеченный вариант, Esc закрывает. Значение уходит в `onChange`
 * только по Enter, выбору варианта или уходу из поля (понятое набранное);
 * непонятое при уходе сменяется прежним `format(value)`. `suffix` — приглушённый текст справа внутри поля
 * («до 02:10»).
 *
 * Список — `listbox` рядом с полем (не в портале), подсвеченный вариант —
 * `aria-activedescendant`; id — от `useId`, поэтому два поля на одной
 * странице не путают свои списки. Поле открывается только на клиенте
 * (панель брони), так что id не расходится с разметкой сервера.
 */
export function TimeCombobox({
  value,
  onChange,
  options,
  parse,
  format,
  label,
  placeholder,
  suffix,
  inputMode = "text",
  id,
  className,
}: {
  value: number | null;
  onChange: (value: number) => void;
  options: TimeComboboxOption[];
  parse: (text: string) => number | null;
  format: (value: number) => string;
  /** Подпись над полем; связывается с полем через `htmlFor`. */
  label: string;
  placeholder?: string;
  suffix?: ReactNode;
  inputMode?: "text" | "numeric" | "decimal";
  id?: string;
  className?: string;
}) {
  const auto = useId();
  const inputId = id ?? `${auto}-input`;
  const listId = `${auto}-list`;
  const optionId = (i: number) => `${auto}-opt-${i}`;
  const [text, setText] = useState(() => (value === null ? "" : format(value)));
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(false);
  // Подсвеченный вариант хранится значением, не номером: список «Придут в» сдвигается
  // на смене получаса, и номер указал бы на соседний вариант — Enter взял бы не тот.
  const [hlValue, setHlValue] = useState<number | null>(null);
  const hl = hlValue === null ? -1 : options.findIndex((o) => o.value === hlValue);
  const setHl = (index: number) => setHlValue(options[index]?.value ?? null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const focused = useRef(false);

  // Значение поменяли снаружи (другой день, вариант из списка) — показать его, если поле не в работе.
  useEffect(() => {
    if (!focused.current) setText(value === null ? "" : format(value));
  }, [value, format]);

  useEffect(() => {
    if (!open || hl < 0) return;
    list.current?.querySelector<HTMLElement>(`[data-index="${hl}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, hl]);

  const show = () => {
    if (open) return;
    setHl(highlightFor(options, "", value));
    setOpen(true);
  };
  const pick = (v: number) => {
    onChange(v);
    setText(format(v));
    setTyped(false);
    setOpen(false);
  };
  const invalid = typedInvalid(text, typed, parse);
  // Пустой список (сегодня уже за полночь) не раскрывается: время вводится руками.
  const listOpen = open && options.length > 0;

  return (
    <div className={cn("relative", className)}>
      <label htmlFor={inputId} className="mb-2 block text-sm font-medium">
        {label}
      </label>
      <div className="relative">
        <input
          ref={input}
          id={inputId}
          role="combobox"
          aria-expanded={listOpen}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={listOpen && hl >= 0 ? optionId(hl) : undefined}
          aria-invalid={invalid || undefined}
          autoComplete="off"
          inputMode={inputMode}
          placeholder={placeholder}
          value={text}
          className={cn(
            "flex h-10 w-full rounded-md border border-input bg-background py-2 pl-3 pr-10 text-base tabular-nums placeholder:text-muted-foreground md:text-sm",
            fieldFocusClass,
            fieldInvalidClass,
          )}
          onFocus={(e) => {
            focused.current = true;
            show();
            e.currentTarget.select();
          }}
          onClick={show}
          onBlur={() => {
            focused.current = false;
            setOpen(false);
            const parsed = typed && text.trim() ? parse(text) : null;
            setTyped(false);
            if (parsed !== null) {
              onChange(parsed);
              setText(format(parsed));
            } else {
              setText(value === null ? "" : format(value));
            }
          }}
          onChange={(e) => {
            const next = e.target.value;
            setText(next);
            setTyped(true);
            setOpen(true);
            // Набранное не применяется по ходу ввода («231» — ещё не 02:31): только Enter,
            // уход из поля или выбор варианта.
            setHl(highlightFor(options, next, parse(next) ?? value));
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (!open) {
                show();
                return;
              }
              setTyped(false);
              setHl(moveHighlight(hl, e.key === "ArrowDown" ? 1 : -1, options.length));
            } else if (e.key === "Enter") {
              if (!open && !typed) return;
              e.preventDefault();
              const v = commitOnEnter(options, text, typed, hl, parse);
              if (v !== null) pick(v);
              else setOpen(false);
            } else if (e.key === "Escape" && open) {
              // Esc закрывает только список, не всю панель (панель смотрит на aria-expanded).
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
            } else if (e.key === "Tab") {
              setOpen(false);
            }
          }}
        />
        {suffix && (
          <span className="pointer-events-none absolute right-10 top-1/2 -translate-y-1/2 text-[13px] tabular-nums text-muted-foreground">
            {suffix}
          </span>
        )}
        {/* Вариантов нет (сегодня уже поздно) — стрелки нет: время вводится руками. */}
        {options.length > 0 && <button
          type="button"
          tabIndex={-1}
          aria-label={listOpen ? "Скрыть варианты" : "Показать варианты"}
          className="absolute right-1 top-1/2 flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          onMouseDown={(e) => {
            e.preventDefault();
            if (open) setOpen(false);
            else input.current?.focus();
          }}
        >
          <ChevronDown className={cn("motion-chevron size-4", listOpen && "rotate-180")} />
        </button>}
      </div>
      <div
        ref={list}
        id={listId}
        role="listbox"
        aria-label={label}
        // Прокручиваемый блок Chrome делает фокусируемым — Tab из поля должен идти дальше, к следующему полю.
        tabIndex={-1}
        inert={!listOpen}
        data-open={listOpen}
        className={cn(
          "absolute inset-x-0 top-[calc(100%+6px)] z-20 max-h-64 overflow-y-auto rounded-[10px] border bg-popover p-1 text-popover-foreground shadow-md",
          "origin-top transition-[opacity,transform] duration-150 ease-in",
          listOpen
            ? "translate-y-0 scale-100 opacity-100 duration-300 ease-[var(--ease-soft)]"
            : "pointer-events-none -translate-y-1 scale-[0.98] opacity-0",
        )}
      >
        {options.map((o, i) => {
          const selected = o.value === value;
          return (
            <div
              key={`${o.value}-${o.label}`}
              id={optionId(i)}
              data-index={i}
              role="option"
              aria-selected={selected}
              // mousedown, а не click: поле не теряет фокус до выбора.
              onMouseDown={(e) => {
                e.preventDefault();
                pick(o.value);
              }}
              onMouseMove={() => hl !== i && setHl(i)}
              className={cn(
                "flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm tabular-nums",
                i === hl && "bg-accent",
                selected && "font-medium",
              )}
            >
              <span>{o.label}</span>
              {o.hint && <span className="text-xs text-muted-foreground">{o.hint}</span>}
              {selected && <Check className="ml-auto size-3.5 text-brand" />}
            </div>
          );
        })}
      </div>
    </div>
  );
}
