/**
 * Блок «Задачи на сегодня» главной станции: сколько принято и порядок строк.
 * Статусы — существующие подписи `taskStatus` раздела «Задачи».
 * Чистый модуль без React и Next.
 */
import type { TaskOccurrence } from "../schedule/tasks.ts";

/** Ждёт проверки — первым (это работа станции), выполненные — в конце, остальные по сроку. */
function rank(status: TaskOccurrence["status"]): number {
  if (status === "submitted") return 0;
  if (status === "completed") return 2;
  return 1;
}

const deadline = (o: TaskOccurrence) => (o.deadline_at ? new Date(o.deadline_at).getTime() : Infinity);

export function summarizeTasks(rows: TaskOccurrence[]): { done: number; total: number; rows: TaskOccurrence[] } {
  const sorted = [...rows].sort(
    (a, b) =>
      rank(a.status) - rank(b.status) ||
      deadline(a) - deadline(b) ||
      (a.snapshot?.name ?? "").localeCompare(b.snapshot?.name ?? "", "ru") ||
      a.id.localeCompare(b.id),
  );
  return { done: rows.filter((o) => o.status === "completed").length, total: rows.length, rows: sorted };
}

function clock(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone }).format(
    new Date(iso),
  );
}

/** Время в строке: когда принято или сдано, иначе срок («до 19:00»); null — нечего показать. */
export function taskWhen(o: TaskOccurrence, timezone: string): string | null {
  if (o.status === "completed" && o.completed_at) return clock(o.completed_at, timezone);
  if (o.status === "submitted" && o.submitted_at) return clock(o.submitted_at, timezone);
  return o.deadline_at ? `до ${clock(o.deadline_at, timezone)}` : null;
}
