"use client";
import { useRef, useState } from "react";
import { Check, ChevronDown, Plus } from "lucide-react";
import { defaultFilter } from "cmdk";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from "@/components/ui/popover";
import {
  Command,
  CommandInput,
  CommandList,
  CommandItem,
  CommandEmpty,
} from "@/components/ui/command";
/** Значение строки «Добавить «…»»: фильтр ставит её последней, но не прячет. */
const CREATE_VALUE = "__create__";
const same = (a: string, b: string) => a.trim().toLocaleLowerCase("ru") === b.trim().toLocaleLowerCase("ru");

/**
 * Выбор нескольких значений из списка с поиском. `display="chips"` — выбранное
 * видно целиком чипами с переносом, поле растёт в высоту (анкета гостя: тип
 * личности, хобби); по умолчанию — одной строкой через запятую с обрезкой.
 * `onCreate` — можно добавить свой вариант: набранный текст, которого нет в
 * списке, предлагается строкой «Добавить «…»» (игры гостя). `max` — сколько
 * можно выбрать: дальше невыбранные варианты и добавление недоступны.
 * `keepOrder` — выбранное показывается в порядке `selectedIds` (как записано), а не списка.
 */
export function MultiOptionPicker({
  id,
  label,
  options,
  selectedIds,
  onChange,
  disabled = false,
  placeholder = "Выберите значения",
  searchPlaceholder = "Найти",
  display = "text",
  onCreate,
  createMaxLength = 100,
  max,
  keepOrder = false,
}: {
  id?: string;
  label: string;
  options: { id: string; label: string; disabled?: boolean }[];
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
  placeholder?: string;
  searchPlaceholder?: string;
  display?: "text" | "chips";
  onCreate?: (label: string) => void;
  /** Длина нового варианта — не больше (поле поиска не даст набрать длиннее). */
  createMaxLength?: number;
  max?: number;
  keepOrder?: boolean;
}) {
  const trigger = useRef<HTMLButtonElement>(null),
    [open, setOpen] = useState(false),
    [query, setQuery] = useState("");
  const full = max !== undefined && selectedIds.length >= max;
  const typed = query.trim();
  const canCreate = !!onCreate && !!typed && !full && !options.some((o) => same(o.label, typed));
  const picked = keepOrder
    ? selectedIds.flatMap((id) => options.find((o) => o.id === id)?.label ?? [])
    : options.filter((o) => selectedIds.includes(o.id)).map((o) => o.label);
  const selected = picked.join(", ");
  const chips = display === "chips";
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <Button
          id={id}
          ref={trigger}
          type="button"
          variant="outline"
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          disabled={disabled}
          className={cn(
            "w-full min-w-0 justify-between gap-2 px-3 text-left text-sm font-normal",
            chips && picked.length ? "h-auto min-h-10 whitespace-normal py-1.5" : "h-10",
          )}
        >
          {chips && picked.length ? (
            <span className="flex min-w-0 flex-wrap gap-1.5">
              {picked.map((l) => (
                <span key={l} className="inline-flex h-6 items-center rounded-md bg-muted px-2 text-[13px]">
                  {l}
                </span>
              ))}
            </span>
          ) : (
            <span className="truncate" data-tip={selected} data-tip-overflow>
              {selected || placeholder}
            </span>
          )}
          <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        portalContainer={trigger.current?.closest<HTMLElement>(
          '[role="dialog"]',
        )}
        className="w-[var(--radix-popover-trigger-width)] max-w-[calc(100vw-32px)] p-0"
      >
        <Command
          filter={onCreate ? (value, search, keywords) => (value === CREATE_VALUE ? 0.001 : defaultFilter(value, search, keywords)) : undefined}
        >
          <CommandInput
            placeholder={searchPlaceholder}
            value={query}
            onValueChange={setQuery}
            maxLength={onCreate ? createMaxLength : undefined}
          />
          <CommandList className="max-h-[min(320px,50dvh)] overscroll-contain touch-pan-y">
            <CommandEmpty>Ничего не найдено</CommandEmpty>
            {options.map((o) => (
              <CommandItem
                key={o.id}
                value={`${o.label} ${o.id}`}
                disabled={o.disabled || (full && !selectedIds.includes(o.id))}
                onSelect={() =>
                  onChange(
                    selectedIds.includes(o.id)
                      ? selectedIds.filter((id) => id !== o.id)
                      : [...selectedIds, o.id],
                  )
                }
                className="gap-2 px-3 py-2.5"
              >
                <span>{o.label}</span>
                {selectedIds.includes(o.id) && (
                  <Check className="ml-auto size-4 text-brand" />
                )}
              </CommandItem>
            ))}
            {canCreate && (
              <CommandItem
                value={CREATE_VALUE}
                onSelect={() => {
                  onCreate?.(typed);
                  setQuery("");
                }}
                className="gap-2 px-3 py-2.5"
              >
                <Plus className="text-muted-foreground" />
                <span className="min-w-0 break-words">Добавить «{typed}»</span>
              </CommandItem>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
