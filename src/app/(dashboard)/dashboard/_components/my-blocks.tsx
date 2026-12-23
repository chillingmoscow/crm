import Link from "next/link";
import { BookMarked, CalendarDays, ListChecks } from "lucide-react";

import { KbPageIcon } from "@/components/knowledge/kb-page-icon";
import { AnimatedMoney } from "@/components/shared/animated-money";
import { Metric, MetricStrip } from "@/components/shared/metric-strip";
import { formatRub } from "@/components/shared/money";
import { Button } from "@/components/ui/button";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { formatDayMonth, formatWeekdayDayMonth } from "@/lib/format/date";
import { countRu } from "@/lib/format/plural";
import { getHomeContext } from "@/lib/home/context";
import { loadMyAccrued, loadShiftCompany, loadMyReading, loadMyShifts, loadMyTasks, type MyTask } from "@/lib/home/my-day";
import { capitalize } from "@/lib/home/attention-text";
import { relativeDayLabel } from "@/lib/home/today";
import { taskStatus } from "@/lib/schedule/tasks";
import { cn } from "@/lib/utils";

import { BlockEmpty, BlockError, HomeSection, SectionLink } from "./section";

const MONTHS_NOMINATIVE = [
  "январь", "февраль", "март", "апрель", "май", "июнь",
  "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь",
];

function timeIn(iso: string, timeZone: string) {
  return new Date(iso).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone });
}

/** День смены по часам заведения: «Сегодня», «Завтра» или «Суббота, 29 ноября». */
function dayLabel(iso: string, today: string, timeZone: string) {
  const day = new Date(iso).toLocaleDateString("sv-SE", { timeZone });
  return relativeDayLabel(day, today) ?? capitalize(formatWeekdayDayMonth(day) ?? day);
}

/**
 * Ближайшая смена — первое, что сотруднику нужно на телефоне: когда, кем и с кем.
 * Остальные — ниже, в «Следующих сменах».
 */
export async function MyNextShiftBlock() {
  const ctx = await getHomeContext();
  if (!ctx) return null;
  let shift: Awaited<ReturnType<typeof loadMyShifts>>[number] | undefined;
  try {
    shift = (await loadMyShifts())[0];
  } catch (error) {
    console.error("[home] next shift:", error);
    return (
      <HomeSection title="Ближайшая смена">
        <BlockError what="смены" />
      </HomeSection>
    );
  }
  // Кто ещё на смене — дополнение: без него смену всё равно показываем.
  const company = shift
    ? await loadShiftCompany(shift).catch((error) => {
        console.error("[home] shift company:", error);
        return null;
      })
    : null;
  const now = Date.now();
  const live = !!shift && Date.parse(shift.startsAt) <= now && Date.parse(shift.endsAt) > now;
  const role = shift?.title?.trim() || company?.role;
  return (
    <HomeSection
      title={live ? "Смена идёт" : "Ближайшая смена"}
      action={<SectionLink href="/schedule" label="Расписание" />}
      className="flex flex-col"
    >
      {shift ? (
        <div className="space-y-1">
          <p className="flex flex-wrap items-baseline gap-x-3 text-xl font-semibold leading-tight">
            <span>{live ? `До ${timeIn(shift.endsAt, ctx.timezone)}` : dayLabel(shift.startsAt, ctx.calendarDay, ctx.timezone)}</span>
            {live ? null : (
              <span className="tabular-nums">
                {timeIn(shift.startsAt, ctx.timezone)}–{timeIn(shift.endsAt, ctx.timezone)}
              </span>
            )}
          </p>
          {role ? <p className="text-sm">{role}</p> : null}
          {company?.mates ? <p className="text-sm text-muted-foreground">{company.mates}</p> : null}
        </div>
      ) : (
        <BlockEmpty>Ближайших смен в графике нет</BlockEmpty>
      )}
    </HomeSection>
  );
}

/**
 * Мои ближайшие смены. `rest` — без первой: она уже стоит наверху. `hideEmpty` — у того, кто видит заведение целиком:
 * пустой личный блок ему не нужен.
 */
export async function MyShiftsBlock({ hideEmpty = false, rest = false }: { hideEmpty?: boolean; rest?: boolean }) {
  const ctx = await getHomeContext();
  if (!ctx) return null;
  const title = rest ? "Следующие смены" : "Мои смены";
  let shifts: Awaited<ReturnType<typeof loadMyShifts>>;
  try {
    shifts = (await loadMyShifts()).slice(rest ? 1 : 0);
  } catch (error) {
    // Об ошибке уже сказано в «Ближайшей смене».
    if (rest) return null;
    console.error("[home] my shifts:", error);
    return (
      <HomeSection title={title}>
        <BlockError what="смены" />
      </HomeSection>
    );
  }
  if (hideEmpty && shifts.length === 0) return null;
  return (
    <HomeSection title={title} action={rest ? undefined : <SectionLink href="/schedule" label="Расписание" />}>
      {shifts.length === 0 ? (
        <BlockEmpty>Ближайших смен в графике нет</BlockEmpty>
      ) : (
        <ul className="-mx-2">
          {shifts.map((s, i) => {
            const now = Date.now();
            const live = Date.parse(s.startsAt) <= now && Date.parse(s.endsAt) > now;
            return (
              <li
                key={s.id}
                className="table-row-in flex items-center gap-3 rounded-md px-2 py-2"
                style={{ animationDelay: `${i * 40}ms` }}
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
                  <CalendarDays className="size-4" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  {/* Ночная смена, начатая вчера, — «Идёт сейчас», а не «Вчера». */}
                  <span className={cn("block text-sm font-medium", live && "text-emerald-700 dark:text-emerald-400")}>
                    {live ? "Идёт сейчас" : dayLabel(s.startsAt, ctx.calendarDay, ctx.timezone)}
                  </span>
                  <span className="block break-words text-xs text-muted-foreground tabular-nums">
                    {timeIn(s.startsAt, ctx.timezone)}–{timeIn(s.endsAt, ctx.timezone)}
                    {s.title ? ` · ${s.title}` : ""}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </HomeSection>
  );
}

/** Начислено за месяц — досчитывается. Нет карточки в «Зарплате» — блока нет. */
export async function MyAccruedBlock() {
  let data: Awaited<ReturnType<typeof loadMyAccrued>>;
  try {
    data = await loadMyAccrued();
  } catch (error) {
    console.error("[home] my accrued:", error);
    return <BlockError what="начисления" />;
  }
  if (!data) return null;
  const month = MONTHS_NOMINATIVE[Number(data.month.slice(5, 7)) - 1];
  return (
    <MetricStrip label={`Начислено за ${month}`} className="motion-rise">
      <Metric
        primary
        label={`Начислено за ${month}`}
        value={<AnimatedMoney value={data.salary} />}
        hint={data.shifts ? `За ${countRu(data.shifts, "смену", "смены", "смен")}` : "Смен в этом месяце пока нет"}
      />
      {data.tips > 0 ? (
        <Metric label="Чаевые" value={<AnimatedMoney value={data.tips} />} hint={`Всего с зарплатой ${formatRub(data.salary + data.tips)}`} />
      ) : null}
    </MetricStrip>
  );
}

const TASK_TONE: Partial<Record<MyTask["status"], StatusTone>> = {
  assigned: "neutral",
  in_progress: "info",
  returned: "warning",
};

/** Мои задачи, которые ждут меня. */
export async function MyTasksBlock({ hideEmpty = false }: { hideEmpty?: boolean }) {
  const ctx = await getHomeContext();
  if (!ctx) return null;
  let tasks: MyTask[];
  try {
    tasks = await loadMyTasks();
  } catch (error) {
    console.error("[home] my tasks:", error);
    return (
      <HomeSection title="Мои задачи">
        <BlockError what="задачи" />
      </HomeSection>
    );
  }
  if (hideEmpty && tasks.length === 0) return null;
  return (
    <HomeSection title="Мои задачи" action={<SectionLink href="/schedule?view=tasks" label="Все задачи" />}>
      {tasks.length === 0 ? (
        <BlockEmpty>Открытых задач нет</BlockEmpty>
      ) : (
        <ul className="-mx-2">
          {tasks.map((t, i) => (
            <li
              key={t.id}
              className="table-row-in flex items-center gap-3 rounded-md px-2 py-2"
              style={{ animationDelay: `${i * 40}ms` }}
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
                <ListChecks className="size-4" aria-hidden />
              </span>
              {/* На телефоне статус под названием, чтобы не сжимать его. */}
              <span className="flex min-w-0 flex-1 flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-3">
                <span className="min-w-0 sm:flex-1">
                  <span className="block break-words text-sm font-medium">{t.title}</span>
                  <span className="block text-xs text-muted-foreground">
                    {relativeDayLabel(t.businessDay, ctx.businessDay) ?? formatDayMonth(t.businessDay)}
                    {t.deadlineAt ? ` · до ${timeIn(t.deadlineAt, ctx.timezone)}` : ""}
                  </span>
                </span>
                <StatusBadge tone={TASK_TONE[t.status] ?? "neutral"}>{taskStatus[t.status]}</StatusBadge>
              </span>
            </li>
          ))}
        </ul>
      )}
    </HomeSection>
  );
}

/** Обязательное чтение из базы знаний, которое ещё не прочитано. */
export async function MyReadingBlock({ hideEmpty = false }: { hideEmpty?: boolean }) {
  const { rows, error } = await loadMyReading();
  if (error)
    return (
      <HomeSection title="Обязательно к прочтению">
        <BlockError what="базу знаний" />
      </HomeSection>
    );
  if (hideEmpty && rows.length === 0) return null;
  return (
    <HomeSection
      title={rows.length ? `Прочитать ${countRu(rows.length, "страницу", "страницы", "страниц")}` : "Обязательно к прочтению"}
      action={
        rows.length ? (
          <Button asChild size="sm" className="shrink-0">
            <Link href={`/knowledge/${rows[0].slug}`}>Читать</Link>
          </Button>
        ) : (
          <SectionLink href="/knowledge" label="База знаний" />
        )
      }
    >
      {rows.length === 0 ? (
        <div className="flex items-center gap-3 py-2">
          <span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
            <BookMarked className="size-4" aria-hidden />
          </span>
          <span className="text-sm text-muted-foreground">Всё прочитано</span>
        </div>
      ) : (
        <ul className="-mx-2">
          {rows.slice(0, 5).map((r, i) => (
            <li key={r.id} className="table-row-in" style={{ animationDelay: `${i * 40}ms` }}>
              <Link
                href={`/knowledge/${r.slug}`}
                className="flex items-center gap-3 rounded-md px-2 py-2 transition-colors hover:bg-muted/60"
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted">
                  <KbPageIcon icon={r.icon} color={r.iconColor} size={16} />
                </span>
                <span className="min-w-0 flex-1 break-words text-sm">{r.title}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </HomeSection>
  );
}
