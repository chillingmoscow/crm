"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { PartyPopper } from "lucide-react";
import { SegmentSwitch } from "@/components/shared/segment-switch";
import { Button } from "@/components/ui/button";
import { unwrapAction } from "@/lib/actions/result";
import { dayLabel } from "@/lib/hall/booking";
import {
  calendarDays, calendarRange, dayLoadText, moreCount, rangeByDate, type HallRangeDay,
} from "@/lib/hall/calendar";
import { HALL_CALENDAR_MODES } from "@/lib/hall/view-prefs";
import { cn } from "@/lib/utils";
import { loadHallRange } from "./hall-actions";
import { useHall } from "./hall-context";

const WEEK_DAYS = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"];
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * «Неделя / Месяц»: сетка дней периода (`calendarRange`), в дне — число резервов и
 * гостей и первые три резерва («19:30 Анастасия», у мероприятия — значок и
 * «Мероприятие»), «ещё N». Клик по дню — этот день в «Столах». Данные
 * (`loadHallRange`) перечитываются при открытии, смене периода и когда у дня на экране
 * (`useHallDay`: живой канал, опрос, свои команды) поменялись резервы или столы —
 * серверным действием в состояние, а не через `revalidatePath`. Заказы кассы (до двух
 * пульсов в минуту) и переход на другой день стрелками период не перечитывают: в нём
 * заказов нет, а новый период и так грузится по смене `from`/`to`. На телефоне — список дней:
 * у месяца только дни с резервами.
 */
export function CalendarView() {
  const hall = useHall();
  const { today, calendarMode: mode, setCalendarMode, setDate, setView, day } = hall;
  const anchor = hall.date ?? today;
  const { from, to } = calendarRange(mode, anchor);
  const [data, setData] = useState<{ from: string; to: string; days: HallRangeDay[] } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const seq = useRef(0);
  // Номер изменения резервов дня на экране: растёт, только когда тот же день пришёл с другими
  // резервами или столами; «сейчас», заказы кассы и смена дня его не трогают.
  const dayKey = useMemo(
    () => JSON.stringify({ ...day, now: null, nowMin: null, openOrders: null, ordersDownSince: null }),
    [day],
  );
  const [seen, setSeen] = useState({ date: day.businessDate, key: dayKey, revision: 0 });
  if (seen.date !== day.businessDate || seen.key !== dayKey) {
    setSeen({
      date: day.businessDate,
      key: dayKey,
      revision: seen.date === day.businessDate ? seen.revision + 1 : seen.revision,
    });
  }
  const revision = seen.revision;

  useEffect(() => {
    const n = ++seq.current;
    loadHallRange(from, to)
      .then((r) => {
        if (n !== seq.current) return;
        setData({ from, to, days: unwrapAction(r) });
        setFailed(null);
      })
      .catch((e: unknown) => {
        if (n !== seq.current) return;
        setFailed(e instanceof Error ? e.message : "Не удалось загрузить резервы за период");
      });
    // `revision` — резервы дня на экране поменялись: могли поменяться и в других днях периода.
  }, [from, to, revision, attempt]);

  const shown = data && data.from === from && data.to === to ? data : null;
  const byDate = useMemo(() => rangeByDate(shown?.days ?? data?.days ?? []), [shown, data]);
  const dates = calendarDays(from, to);
  const month = anchor.slice(0, 7);
  const open = (date: string) => {
    setDate(date);
    setView("cards");
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <SegmentSwitch ariaLabel="Период" value={mode} options={HALL_CALENDAR_MODES} onChange={setCalendarMode} />
      </div>
      {failed && (
        <div
          role="status"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm"
        >
          <span>{failed}</span>
          <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
            Повторить
          </Button>
        </div>
      )}
      <div
        aria-busy={!shown || undefined}
        className={cn("transition-opacity duration-150", !shown && "opacity-60")}
      >
        {/* Телефон: список дней (у месяца — только дни с резервами). */}
        <ul className="flex flex-col gap-2 md:hidden">
          {dates
            .filter((d) => (mode === "week" ? true : d.startsWith(month) && byDate.has(d)))
            .map((d) => (
              <li key={d}>
                <DayCell date={d} load={byDate.get(d)} today={today} onOpen={open} list />
              </li>
            ))}
          {mode === "month" && shown && !dates.some((d) => d.startsWith(month) && byDate.has(d)) && (
            <li className="py-6 text-center text-sm text-muted-foreground">В этом месяце резервов нет</li>
          )}
        </ul>
        <div className="hidden md:block">
          <div className="grid grid-cols-7 gap-2">
            {WEEK_DAYS.map((w) => (
              <span key={w} className="px-1 text-xs font-medium text-muted-foreground">{w}</span>
            ))}
            {dates.map((d) => (
              <DayCell
                key={d}
                date={d}
                load={byDate.get(d)}
                today={today}
                onOpen={open}
                outside={mode === "month" && !d.startsWith(month)}
                tall={mode === "week"}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function DayCell({ date, load, today, onOpen, outside = false, tall = false, list = false }: {
  date: string;
  load: HallRangeDay | undefined;
  today: string;
  onOpen: (date: string) => void;
  /** День соседнего месяца в сетке месяца — приглушён. */
  outside?: boolean;
  /** Неделя: ячейки выше. */
  tall?: boolean;
  /** Строка списка на телефоне: с днём недели и месяцем. */
  list?: boolean;
}) {
  const isToday = date === today;
  const more = load ? moreCount(load) : 0;
  const dayNum = Number(date.slice(8));
  return (
    <button
      type="button"
      onClick={() => onOpen(date)}
      aria-label={`${dayLabel(date, today)}${load ? `: ${dayLoadText(load)}` : ": резервов нет"}`}
      className={cn(
        "flex w-full flex-col gap-1 rounded-lg border bg-card p-2 text-left shadow-sm transition-colors duration-150",
        "hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        !list && (tall ? "min-h-40" : "min-h-28"),
        outside && "opacity-50",
      )}
    >
      <span className={cn("text-[13px] font-medium tabular-nums", isToday && "font-semibold text-brand")}>
        {list ? capitalize(dayLabel(date, today)) : dayNum}
      </span>
      {load ? (
        <>
          <span className="text-xs text-muted-foreground">{dayLoadText(load)}</span>
          <span className="flex min-w-0 flex-col gap-0.5">
            {load.first.map((r, i) => (
              <span key={i} className="flex min-w-0 items-center gap-1 text-xs">
                <span className="shrink-0 font-medium tabular-nums">{r.time}</span>
                {r.event && <PartyPopper aria-hidden className="size-3 shrink-0 text-muted-foreground" />}
                <span className="min-w-0 truncate">
                  {r.event ? `Мероприятие${r.name ? ` · ${r.name}` : ""}` : (r.name ?? "Без гостя")}
                </span>
              </span>
            ))}
            {more > 0 && <span className="text-xs text-muted-foreground">ещё {more}</span>}
          </span>
        </>
      ) : (
        list && <span className="text-xs text-muted-foreground">Резервов нет</span>
      )}
    </button>
  );
}
