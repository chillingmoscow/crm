"use client";

import { ArrowLeftRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { CompareMode } from "@/lib/finance/dashboard-compare";
import { SegmentSwitch } from "./segment-switch";

/**
 * С чем сравнивать итоги — чипы-сегменты (DS → «Вкладки»: переключение
 * представлений без второго ряда вкладок). Один выбор вместо двух строк
 * сравнения под каждым показателем. Стоит в шапке страницы: финансовый
 * дашборд, главная «Сегодня».
 */
export function CompareSwitch({
  value,
  previousLabel,
  onChange,
  disabled = false,
  compactOnPhone = false,
}: {
  value: CompareMode;
  /** «Прошлый месяц», «Прошлая неделя» — см. `previousPeriodLabel`. */
  previousLabel: string;
  onChange: (mode: CompareMode) => void;
  disabled?: boolean;
  /** На телефоне — значок с меню: когда в строке периода есть другие кнопки. */
  compactOnPhone?: boolean;
}) {
  const options: { mode: CompareMode; label: string }[] = [
    { mode: "previous", label: previousLabel },
    { mode: "year", label: "Прошлый год" },
  ];
  const segments = (
    <SegmentSwitch
      value={value}
      options={options.map((o) => ({ value: o.mode, label: o.label }))}
      onChange={onChange}
      ariaLabel="Сравнивать итоги с"
      disabled={disabled}
      buttonClassName="text-xs sm:text-sm"
    />
  );
  if (!compactOnPhone) return segments;
  return (
    <>
      <div className="hidden sm:contents">{segments}</div>
      <div className="sm:hidden">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="touch-target size-8 text-muted-foreground"
              aria-label="Сравнивать итоги с"
              disabled={disabled}
            >
              <ArrowLeftRight className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuLabel>Сравнивать с</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={value} onValueChange={(v) => onChange(v as CompareMode)}>
              {options.map((o) => (
                <DropdownMenuRadioItem key={o.mode} value={o.mode}>
                  {o.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </>
  );
}
