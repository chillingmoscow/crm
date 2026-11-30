"use client";

import { Crown, Gamepad2, Hourglass } from "lucide-react";
import { SegmentSwitch } from "@/components/shared/segment-switch";
import { LAST_START_MIN } from "@/lib/hall/booking";
import { formatClock, formatDuration } from "@/lib/hall/time";
import { countRu, pluralRu } from "@/lib/format/plural";
import { useHall } from "./hall-context";
import { ToggleChip } from "./toggle-chip";

const PARTY = [2, 4, 6, 8];
const DURATIONS = [
  { value: 120, label: "2 ч" },
  { value: 180, label: "3 ч" },
];
/** Другой день: вечерние часы, «сейчас» там не имеет смысла. */
const EVENING = [18 * 60, 19 * 60, 20 * 60, 21 * 60, 22 * 60];

/**
 * Время для «Когда»: ближайшие получасы от «сейчас» (сегодня) или вечерние часы;
 * выбранное — в списке, если оно ещё возможно. После последнего времени прихода
 * (за час до закрытия) сегодня вариантов нет — пусто.
 */
export function finderTimes(nowMin: number | null, selected: number): number[] {
  let base = EVENING;
  if (nowMin !== null) {
    const s = Math.ceil(nowMin / 30) * 30;
    base = [s, s + 30, s + 60, s + 120].filter((m) => m <= LAST_START_MIN);
    if (base.length === 0) return [];
  }
  const all = selected <= LAST_START_MIN && (nowMin === null || selected >= nowMin) ? [...base, selected] : base;
  return [...new Set(all)].sort((a, b) => a - b);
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

  // Сегодня уже поздно: заведение закрывается, резервов на сегодня не будет.
  if (times.length === 0) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3 text-[13px] text-muted-foreground shadow-sm">
        <span>Сегодня новых резервов уже не будет: последний приход — в {formatClock(LAST_START_MIN)}.</span>
        <button type="button" className="font-medium text-brand hover:underline" onClick={() => hall.setFinderOpen(false)}>
          Закрыть подбор
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-lg border bg-card px-4 py-3 shadow-sm">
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
        <ToggleChip pressed={finder.console} onClick={() => setFinder({ console: !finder.console })}>
          <Gamepad2 />
          PlayStation
        </ToggleChip>
        <ToggleChip pressed={finder.vip} onClick={() => setFinder({ vip: !finder.vip })}>
          <Crown />
          VIP
        </ToggleChip>
        {hall.isToday && (
          <ToggleChip pressed={finder.soonFree} onClick={() => setFinder({ soonFree: !finder.soonFree })}>
            <Hourglass />
            Скоро освободятся
          </ToggleChip>
        )}
      </div>
      <span className="text-[13px] font-medium text-brand" aria-live="polite">
        {finder.soonFree && hall.isToday
          ? count ? `Скоро ${pluralRu(count, "освободится", "освободятся", "освободятся")} ${countRu(count, "стол", "стола", "столов")}` : "В ближайшие 30 минут столы не освобождаются"
          : count
            ? `${pluralRu(count, "Подходит", "Подходят", "Подходят")} ${countRu(count, "стол", "стола", "столов")}`
            : "Свободных столов нет"}
      </span>
    </div>
  );
}

/** Подпись и чипы-сегменты: один выбор из нескольких. */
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
      <SegmentSwitch value={value} options={options} onChange={onChange} ariaLabel={label} />
    </div>
  );
}
