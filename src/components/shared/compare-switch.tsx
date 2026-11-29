"use client";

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
}: {
  value: CompareMode;
  /** «Прошлый месяц», «Прошлая неделя» — см. `previousPeriodLabel`. */
  previousLabel: string;
  onChange: (mode: CompareMode) => void;
  disabled?: boolean;
}) {
  const options: { mode: CompareMode; label: string }[] = [
    { mode: "previous", label: previousLabel },
    { mode: "year", label: "Прошлый год" },
  ];
  return (
    <SegmentSwitch
      value={value}
      options={options.map((o) => ({ value: o.mode, label: o.label }))}
      onChange={onChange}
      ariaLabel="Сравнивать итоги с"
      disabled={disabled}
      buttonClassName="text-xs sm:text-sm"
    />
  );
}
