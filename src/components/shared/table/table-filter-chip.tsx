"use client";

import { useRef, useState } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/** Shared filter chip; multiple selections stay open until dismissed.
 *  `searchPlaceholder` adds a search field above long option lists
 *  (сотрудники, контрагенты): the list filters by label, selected
 *  options stay visible. */
export function TableFilterChip({
  label,
  multiple,
  value,
  options,
  onChange,
  searchPlaceholder,
}: {
  label: string;
  options: { value: string; label: string }[];
  searchPlaceholder?: string;
} & (
  | { multiple: true; value: string[]; onChange: (value: string[]) => void }
  | { multiple?: false; value: string; onChange: (value: string) => void }
)) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const selected = Array.isArray(value) ? value : value ? [value] : [];
  const active = selected.length > 0;
  const needle = query.trim().toLocaleLowerCase("ru");
  const visible =
    searchPlaceholder && needle
      ? options.filter(
          (o) =>
            selected.includes(o.value) ||
            o.label.toLocaleLowerCase("ru").includes(needle),
        )
      : options;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <div className="relative inline-flex">
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            className={cn(
              "h-8 max-w-[260px] rounded-full pl-3 pr-8 font-normal text-sm",
              active
                ? "bg-brand/10 border-brand/20 text-brand hover:bg-brand/15 hover:text-brand"
                : "bg-muted/60 border-transparent text-muted-foreground hover:bg-muted",
            )}
          >
            <span className="truncate">
              {active
                ? options
                    .filter((o) => selected.includes(o.value))
                    .map((o) => o.label)
                    .join(", ")
                : label}
            </span>
            {!active ? (
              <ChevronDown className="ml-1 size-3.5 shrink-0 opacity-70" />
            ) : null}
          </Button>
        </PopoverTrigger>
        {active ? (
          <button
            type="button"
            aria-label={`Сбросить ${label.toLocaleLowerCase("ru")}`}
            onClick={(e) => {
              e.stopPropagation();
              if (multiple) onChange([]);
              else onChange("");
            }}
            className="touch-target absolute right-1.5 top-1/2 inline-flex size-4 -translate-y-1/2 items-center justify-center rounded-full bg-brand text-brand-foreground hover:bg-brand-hover"
          >
            <X className="size-3" />
          </button>
        ) : null}
      </div>
      <PopoverContent
        align="start"
        tabIndex={-1}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (searchRef.current) searchRef.current.focus({ preventScroll: true });
          else if (event.target instanceof HTMLElement)
            event.target.focus({ preventScroll: true });
        }}
        className="w-64 max-w-[calc(100vw-24px)] p-1"
      >
        {searchPlaceholder ? (
          <div className="relative mb-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              className="h-8 pl-8 text-base sm:text-sm"
            />
          </div>
        ) : null}
        <div
          className="max-h-72 overflow-y-auto"
          aria-label={`Варианты: ${label}`}
        >
          {visible.length === 0 ? (
            <p className="px-3 py-2 text-sm text-muted-foreground">
              Ничего не найдено
            </p>
          ) : null}
          {visible.map((o) => (
            <button
              key={o.value}
              type="button"
              role={multiple ? "checkbox" : undefined}
              aria-checked={
                multiple
                  ? o.value
                    ? selected.includes(o.value)
                    : !active
                  : undefined
              }
              aria-pressed={multiple ? undefined : o.value === value}
              onClick={() => {
                if (multiple)
                  onChange(
                    !o.value
                      ? []
                      : selected.includes(o.value)
                        ? selected.filter((v) => v !== o.value)
                        : [...selected, o.value],
                  );
                else {
                  onChange(o.value);
                  setOpen(false);
                }
              }}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-sm px-3 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent",
                (o.value ? selected.includes(o.value) : !active) && "bg-accent",
              )}
            >
              {o.label}
              {multiple && (o.value ? selected.includes(o.value) : !active) && (
                <Check className="size-3.5 shrink-0" />
              )}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
