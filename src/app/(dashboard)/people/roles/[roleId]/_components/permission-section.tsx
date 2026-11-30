"use client";

import { useState } from "react";
import { Check, ChevronDown, SlidersHorizontal } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import {
  LEVEL_LABELS,
  detectLevel,
  subsectionCodes,
  type DetectedLevel,
  type PermissionSubsectionDef,
} from "./permission-modules";

export type SectionPermission = {
  id: string;
  code: string;
  description: string;
};

type LevelOption = { id: DetectedLevel; label: string; description: string; codes: readonly string[] };

/** Что выдано и какой уровень у подраздела — общее для строки и панели. */
export function subsectionState(
  def: PermissionSubsectionDef,
  perms: SectionPermission[],
  isGranted: (permId: string) => boolean,
) {
  const available = new Set(perms.map((p) => p.code));
  const granted = new Set(perms.filter((p) => isGranted(p.id)).map((p) => p.code));
  const current = detectLevel(def, granted, available);
  const options: LevelOption[] = [
    ...(def.floor ? [] : [{ id: "none" as const, label: LEVEL_LABELS.none, description: "Пункта в меню нет", codes: [] }]),
    ...def.levels.map((l) => ({ ...l, codes: l.codes.filter((c) => available.has(c)) })),
  ];
  const level = def.levels.find((l) => l.id === current);
  return { available, granted, current, options, level, hasAccess: granted.size > 0 || !!def.floor };
}

/**
 * Строка подраздела на вкладке «Права доступа» (вариант А): иконка, название,
 * под ним — что даёт уровень (только если доступ есть), справа выбор уровня
 * или переключатель и кнопка «Настроить вручную» (панель с отдельными правами).
 * Подраздел без своих прав — серая строка-подсказка.
 */
export function PermissionRow({
  def,
  perms,
  isGranted,
  readOnly,
  busy,
  onApplyCodes,
  onOpenDetails,
}: {
  def: PermissionSubsectionDef;
  /** Права подраздела, которые есть в БД, в порядке уровней. */
  perms: SectionPermission[];
  isGranted: (permId: string) => boolean;
  readOnly: boolean;
  busy: boolean;
  /** Выставить подразделу РОВНО эти коды (выбор уровня). */
  onApplyCodes: (codes: ReadonlySet<string>) => void;
  onOpenDetails: () => void;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const Icon = def.icon;

  if (def.levels.length === 0) {
    return (
      <div className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
        <RowIcon icon={Icon} active={false} />
        <div className="min-w-0 flex-1">
          <p className="text-sm text-muted-foreground">{def.label}</p>
          {def.note ? <p className="mt-0.5 text-[13px] leading-snug text-muted-foreground">{def.note}</p> : null}
        </div>
      </div>
    );
  }

  const { granted, current, options, level, hasAccess } = subsectionState(def, perms, isGranted);
  const custom = current === "custom";
  const total = subsectionCodes(def).size;
  const description = custom ? null : level?.description;

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0">
      <div className="flex min-w-0 flex-1 basis-56 items-start gap-3">
        <RowIcon icon={Icon} active={hasAccess} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className={cn("text-sm leading-tight", hasAccess ? "font-medium" : "text-muted-foreground")}>
              {def.label}
            </h3>
            {custom ? (
              <span className="rounded-md bg-amber-500/10 px-1.5 py-0.5 text-[11px] text-amber-700 dark:text-amber-400">
                свой набор · {granted.size} из {perms.length}
              </span>
            ) : null}
          </div>
          {hasAccess && description ? (
            <p className="mt-0.5 text-[13px] leading-snug text-muted-foreground">{description}</p>
          ) : null}
          {def.note && hasAccess ? (
            <p className="mt-0.5 text-[13px] leading-snug text-muted-foreground">{def.note}</p>
          ) : null}
        </div>
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-1 pl-10 sm:pl-0">
        {def.toggle ? (
          <Switch
            checked={granted.size > 0}
            disabled={readOnly || busy}
            aria-label={def.label}
            onCheckedChange={(on) => onApplyCodes(new Set(on ? options[options.length - 1].codes : []))}
          />
        ) : (
          <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                disabled={readOnly || busy}
                aria-label={`${def.label}: ${LEVEL_LABELS[current]}. Изменить уровень доступа`}
                className={cn("font-normal", !hasAccess && "text-muted-foreground")}
              >
                {LEVEL_LABELS[current]}
                <ChevronDown className="opacity-70" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 max-w-[calc(100vw-24px)] p-1">
              <div aria-label={`Уровни доступа: ${def.label}`}>
                {options.map((o) => {
                  const selected = o.id === current;
                  return (
                    <button
                      key={o.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        setPickerOpen(false);
                        if (!selected) onApplyCodes(new Set(o.codes));
                      }}
                      className={cn(
                        "flex w-full items-start justify-between gap-2 rounded-md px-3 py-2 text-left outline-none hover:bg-accent focus-visible:bg-accent",
                        selected && "bg-accent",
                      )}
                    >
                      <span className="min-w-0">
                        <span className="block text-sm">{o.label}</span>
                        <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">{o.description}</span>
                      </span>
                      {selected ? <Check className="mt-0.5 size-3.5 shrink-0" /> : null}
                    </button>
                  );
                })}
              </div>
            </PopoverContent>
          </Popover>
        )}
        {total > 1 ? (
          <Button
            variant="ghost"
            size="icon"
            className={cn("size-8", custom ? "text-brand" : "text-muted-foreground")}
            aria-label={`${def.label}: настроить вручную`}
            onClick={onOpenDetails}
          >
            <SlidersHorizontal className="size-4" />
          </Button>
        ) : (
          <span aria-hidden className="size-8" />
        )}
      </div>
    </div>
  );
}

function RowIcon({ icon: Icon, active }: { icon: PermissionSubsectionDef["icon"]; active: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-7 shrink-0 items-center justify-center rounded-lg",
        active ? "bg-brand/10 text-brand" : "bg-muted text-muted-foreground",
      )}
    >
      <Icon className="size-4" />
    </span>
  );
}
