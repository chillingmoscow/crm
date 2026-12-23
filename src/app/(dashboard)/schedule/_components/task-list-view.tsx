"use client";
import type { ReactNode } from "react";
import { ColorDot } from "@/components/ui/color-dot";
import { DrawerAvatar } from "@/components/ui/drawer-blocks";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { cn } from "@/lib/utils";
import { taskStatus, type TaskOccurrence } from "@/lib/schedule/tasks";
import { shiftTemplateLabel, type Shift, type ShiftTemplate } from "@/lib/schedule/types";
import { dayLabel, timeInZone } from "@/lib/schedule/utils";

/** Тон статуса задачи: ждёт исполнителя — серый, в работе — синий, ждёт проверки — фиолетовый. */
export const STATUS_TONE: Record<TaskOccurrence["status"], StatusTone> = {
  assigned: "neutral",
  in_progress: "info",
  submitted: "accent",
  returned: "warning",
  completed: "success",
  // Срок уже прошёл, сделать сейчас нечего — предупреждение, а не красный.
  missed: "warning",
  blocked: "warning",
};

/** Столбцы списка на компьютере: смена, задача, ответственный, статус. */
const COLUMNS = "md:grid md:grid-cols-[minmax(0,190px)_minmax(0,1fr)_minmax(0,220px)_140px] md:items-center md:gap-4";

type Person = { name: string; avatar: string | null };

/**
 * Вид «Задачи» расписания — список по дням, а не сетка (Павел, 29.11.2026):
 * в строке смена, задача, ответственный и статус. На компьютере — столбцы,
 * на телефоне — строка задачи со сменой и ответственным под ней. Нажатие
 * открывает карточку задачи. Свои задачи подсвечены, как своя строка в сетке.
 */
export function TaskListView({
  days,
  today,
  timezone,
  tasks,
  shifts,
  templates,
  person,
  userId,
  onOpen,
  empty,
}: {
  days: string[];
  today: string;
  timezone: string;
  tasks: TaskOccurrence[];
  shifts: Shift[];
  templates: Map<string, ShiftTemplate>;
  /** Имя и фото ответственного по user_id (null — нет в составе). */
  person: (userId: string | null) => Person | null;
  userId: string;
  onOpen: (task: TaskOccurrence) => void;
  empty: ReactNode;
}) {
  const shiftsById = new Map(shifts.map((shift) => [shift.id, shift]));
  const groups = days
    .map((day) => ({
      day,
      items: tasks
        .filter((task) => task.business_date === day)
        .map((task) => ({ task, shift: task.shift_id ? shiftsById.get(task.shift_id) ?? null : null }))
        .sort(
          (a, b) =>
            (a.shift ? Date.parse(a.shift.starts_at) : Infinity) - (b.shift ? Date.parse(b.shift.starts_at) : Infinity) ||
            a.task.snapshot.name.localeCompare(b.task.snapshot.name, "ru"),
        ),
    }))
    .filter((group) => group.items.length > 0);
  if (!groups.length) return <>{empty}</>;

  const shiftCell = (shift: Shift | null) => {
    if (!shift) return <span className="text-[13px] text-muted-foreground">Смена не назначена</span>;
    const template = shift.template_id ? templates.get(shift.template_id) : undefined;
    return (
      <span className="flex min-w-0 items-center gap-2">
        <ColorDot color={template?.color ?? shift.color} />
        <span className="min-w-0">
          <span className="block text-[13px] tabular-nums">
            {timeInZone(shift.starts_at, timezone)}–{timeInZone(shift.ends_at, timezone)}
          </span>
          <span className="block break-words text-xs text-muted-foreground">
            {template ? shiftTemplateLabel(template) : shift.title}
          </span>
        </span>
      </span>
    );
  };
  const assigneeCell = (task: TaskOccurrence) => {
    const who = person(task.user_id);
    const name = who?.name || task.employee_name || "";
    if (!name) return <span className="text-[13px] text-muted-foreground">Без сотрудника</span>;
    return (
      <span className="flex min-w-0 items-center gap-2">
        <DrawerAvatar name={name} src={who?.avatar} size="sm" />
        <span className="min-w-0 break-words text-[13px]">
          {name}
          {task.user_id === userId && <span className="text-muted-foreground"> (вы)</span>}
        </span>
      </span>
    );
  };
  const status = (task: TaskOccurrence) =>
    task.planned ? (
      <span data-tip="Появится у сотрудника в день смены">
        <StatusBadge tone="neutral">Запланирована</StatusBadge>
      </span>
    ) : (
      <StatusBadge tone={STATUS_TONE[task.status]}>{taskStatus[task.status]}</StatusBadge>
    );

  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <div className={cn("hidden border-b bg-muted px-4 py-3 text-xs font-medium text-muted-foreground", COLUMNS)}>
        <span>Смена</span>
        <span>Задача</span>
        <span>Ответственный</span>
        <span>Статус</span>
      </div>
      {groups.map(({ day, items }) => (
        <section key={day} aria-label={dayLabel(day, { weekday: "long", day: "numeric", month: "long" })}>
          <h3
            className={cn(
              "border-b bg-muted/50 px-4 py-2 text-sm font-medium first-letter:uppercase",
              day === today && "text-brand",
            )}
          >
            {dayLabel(day, { weekday: "long", day: "numeric", month: "long" })}
            <span className="ml-2 font-normal text-muted-foreground">· {items.length}</span>
          </h3>
          <ul>
            {items.map(({ task, shift }) => (
              <li key={task.id} className="border-b last:border-b-0">
                <button
                  type="button"
                  onClick={() => onOpen(task)}
                  aria-label={`Задача: ${task.snapshot.name}, ${task.planned ? "запланирована" : taskStatus[task.status]}`}
                  className={cn(
                    "w-full px-4 py-3 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    task.user_id === userId && "bg-brand/5 dark:bg-brand/10",
                    COLUMNS,
                  )}
                >
                  {/* Телефон: задача и статус сверху, смена и ответственный под ними. */}
                  <span className="flex items-start justify-between gap-3 md:hidden">
                    <span className={cn("min-w-0 break-words text-sm font-medium", task.planned && "text-muted-foreground")}>
                      {task.snapshot.name}
                    </span>
                    <span className="shrink-0">{status(task)}</span>
                  </span>
                  <span className="mt-2 grid gap-1.5 md:hidden">
                    {shiftCell(shift)}
                    {assigneeCell(task)}
                  </span>
                  {/* Компьютер: столбцы. */}
                  <span className="hidden min-w-0 md:block">{shiftCell(shift)}</span>
                  <span
                    className={cn(
                      "hidden min-w-0 break-words text-sm font-medium md:block",
                      task.planned && "text-muted-foreground",
                    )}
                  >
                    {task.snapshot.name}
                  </span>
                  <span className="hidden min-w-0 md:block">{assigneeCell(task)}</span>
                  <span className="hidden md:block">{status(task)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
