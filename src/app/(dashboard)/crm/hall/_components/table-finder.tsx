"use client";

import type { ReactNode } from "react";
import { Crown, Gamepad2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatClock, formatDuration } from "@/lib/hall/time";
import { countRu, pluralRu } from "@/lib/format/plural";
import { cn } from "@/lib/utils";
import { useHall } from "./hall-context";

const PARTY = [2, 4, 6, 8];
const DURATIONS = [
  { value: 120, label: "2 ч" },
  { value: 180, label: "3 ч" },
];
/** Другой день: вечерние часы, «сейчас» там не имеет смысла. */
const EVENING = [18 * 60, 19 * 60, 20 * 60, 21 * 60, 22 * 60];

/** Время для «Когда»: ближайшие получасы от «сейчас» (сегодня) или вечерние часы; выбранное — всегда в списке. */
export function finderTimes(nowMin: number | null, selected: number): number[] {
  let base = EVENING;
  if (nowMin !== null) {
    const s = Math.ceil(nowMin / 30) * 30;
    base = [s, s + 30, s + 60, s + 120];
  }
  return [...new Set([...base, selected])].sort((a, b) => a - b);
}

/**
 * «Подобрать стол» — панель под шапкой (спека, «Экран „Зал“»): когда, гостей,
 * на сколько, PlayStation, VIP. Итог (`fits` в контексте) подсвечивает
 * подходящие столы во всех видах и гасит остальные.
 */
export function TableFinder() {
  const hall = useHall();
  const { finder, setFinder, fits } = hall;
  const times = finderTimes(hall.isToday ? hall.nowMin : null, finder.startMin);
  const count = fits ? [...fits.values()].filter((f) => f.ok).length : 0;

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-3 rounded-lg border bg-card p-3 shadow-sm">
      <Segments
        label="Когда"
        value={finder.startMin}
        options={times.map((m) => ({ value: m, label: formatClock(m) }))}
        onChange={(startMin) => setFinder({ startMin })}
      />
      <Segments
        label="Гостей"
        value={finder.partySize}
        options={[...new Set([...PARTY, finder.partySize])].sort((a, b) => a - b).map((n) => ({ value: n, label: String(n) }))}
        onChange={(partySize) => setFinder({ partySize })}
      />
      <Segments
        label="На сколько"
        value={finder.durationMin}
        options={DURATIONS.some((d) => d.value === finder.durationMin) ? DURATIONS : [...DURATIONS, { value: finder.durationMin, label: formatDuration(finder.durationMin) }]}
        onChange={(durationMin) => setFinder({ durationMin })}
      />
      <div className="flex items-center gap-2">
        <Toggle pressed={finder.console} onClick={() => setFinder({ console: !finder.console })}>
          <Gamepad2 />
          PlayStation
        </Toggle>
        <Toggle pressed={finder.vip} onClick={() => setFinder({ vip: !finder.vip })}>
          <Crown />
          VIP
        </Toggle>
      </div>
      <span className="ml-auto text-[13px] font-medium text-brand" aria-live="polite">
        {count
          ? `${pluralRu(count, "Подходит", "Подходят", "Подходят")} ${countRu(count, "стол", "стола", "столов")}`
          : "Свободных столов нет"}
      </span>
    </div>
  );
}

/** Чипы-сегменты (как `CompareSwitch`): один выбор из нескольких. */
function Segments({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: number;
  options: { value: number; label: string }[];
  onChange: (value: number) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-[13px] text-muted-foreground">{label}</span>
      <div role="group" aria-label={label} className="inline-flex h-9 items-center gap-1 rounded-md bg-muted/55 p-1">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            aria-pressed={value === o.value}
            onClick={() => value !== o.value && onChange(o.value)}
            className={cn(
              "h-full whitespace-nowrap rounded-[6px] px-3 text-sm tabular-nums text-muted-foreground transition-colors duration-200 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              value === o.value && "bg-background text-brand shadow-sm hover:text-brand",
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function Toggle({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "transition-colors duration-200",
        pressed ? "border-brand bg-brand/10 text-brand hover:bg-brand/15 hover:text-brand" : "text-muted-foreground",
      )}
    >
      {children}
    </Button>
  );
}
