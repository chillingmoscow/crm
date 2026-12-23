import { formatDateCell } from "../format/date.ts";
import type { GuestConfiguration } from "./types.ts";

type QrStats = NonNullable<GuestConfiguration["qrStats"]>;

/** Задание чтения гостей ещё идёт (ждёт очереди, читает или сохраняет). */
export function guestReadLive(job: GuestConfiguration["job"] | undefined): boolean {
  return job?.state === "pending" || job?.state === "running";
}

const n = (v: number) => v.toLocaleString("ru-RU");

/**
 * Когда снова спросить о задании, мс от `now`: не чаще раза в 10 с, а если задание ждёт
 * повтора после сбоя или паузы Quick Resto — к её концу (плюс секунда).
 */
export function guestReadPollDelay(job: GuestConfiguration["job"] | undefined, now: number = Date.now()): number {
  const until = Math.max(
    job?.retryAt ? Date.parse(job.retryAt) : 0,
    job?.pausedUntil ? Date.parse(job.pausedUntil) : 0,
  );
  return Math.max(10000, Number.isFinite(until) && until > 0 ? until - now + 1000 : 0);
}

function format(d: Date, opts: Intl.DateTimeFormatOptions, timeZone?: string | null) {
  try {
    return new Intl.DateTimeFormat("ru-RU", { ...opts, ...(timeZone ? { timeZone } : {}) }).format(d);
  } catch {
    // Пояс, которого не знает браузер, — пояс браузера.
    return new Intl.DateTimeFormat("ru-RU", opts).format(d);
  }
}

/** Дата в поясе заведения: «30 ноя». */
export function venueDay(iso: string, timeZone?: string | null, now: Date = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  try {
    return formatDateCell(at, timeZone ?? undefined, { now }) ?? "";
  } catch {
    return formatDateCell(at, undefined, { now }) ?? "";
  }
}

/** Время в поясе заведения: «21:46», а не сегодня — «30 ноя, 21:46». */
export function venueTime(iso: string, timeZone?: string | null, now: Date = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const time = format(at, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, timeZone);
  const day = venueDay(iso, timeZone, now);
  return day === venueDay(now.toISOString(), timeZone, now) ? time : `${day}, ${time}`;
}

/**
 * Строка состояния «Обновить базу»: «В очереди с 21:46» → «Читаю клиентов Quick Resto: 1 200 ·
 * проход 1/2» → «Сохраняю 2 000 из 5 753» → «Готово 21:56». `tone: "error"` — задание
 * закончилось ошибкой или ждёт повтора после сбоя. Quick Resto попросил подождать (429 в любой
 * полосе подключения) — «Quick Resto просил подождать до 21:58»: задание ждёт, это не сбой.
 * null — заданий ещё не было.
 */
export function guestReadProgress(
  job: GuestConfiguration["job"] | undefined,
  timeZone?: string | null,
  now: Date = new Date(),
): { text: string; tone: "muted" | "error" } | null {
  if (!job) return null;
  const at = (iso: string | null) => (iso ? venueTime(iso, timeZone, now) : "");
  if (job.state === "done") return { text: job.finishedAt ? `Готово ${at(job.finishedAt)}` : "Готово", tone: "muted" };
  if (job.state === "error")
    return {
      text: `Не удалось обновить${job.finishedAt ? ` (${at(job.finishedAt)})` : ""}: ${job.error ?? "ошибка чтения Quick Resto"}`,
      tone: "error",
    };
  if (job.retryAt)
    return {
      text: `Повтор в ${at(job.retryAt)}${job.error ? `: ${job.error}` : ""}`,
      tone: "error",
    };
  if (job.pausedUntil) return { text: `Quick Resto просил подождать до ${at(job.pausedUntil)}`, tone: "muted" };
  if (!job.started) return { text: `В очереди с ${at(job.queuedAt)}`, tone: "muted" };
  if (job.phase === "publish") {
    const saving = n(job.saving ?? job.cursor);
    return { text: job.total != null ? `Сохраняю ${saving} из ${n(job.total)}` : `Сохраняю ${saving}`, tone: "muted" };
  }
  return {
    text: `Читаю клиентов Quick Resto: ${n(job.read ?? job.cursor)} · проход ${job.phase === "verify" ? "2/2" : "1/2"}`,
    tone: "muted",
  };
}

/**
 * Строки о статистике клиентов Quick Resto в настройках гостей: даты регистрации и чеки.
 * `clients` — клиентов в последнем сохранённом чтении базы. Пусто — сборка базы раньше 475.
 */
export function guestQrStatsLines(
  stats: QrStats | undefined, clients: number, timeZone?: string | null, now: Date = new Date(),
): string[] {
  if (!stats) return [];
  const dates = `Даты регистрации: прочитано ${n(stats.dated)}${clients > 0 ? ` из ${n(clients)}` : ""}`;
  let checks: string;
  if (stats.checksFullAt) {
    checks = `Чеки: полный проход завершён ${venueDay(stats.checksFullAt, timeZone, now)}`;
  } else if (stats.checksPhase === "backfill" && (stats.checksRead ?? 0) > 0) {
    checks = `Чеки: идёт полный проход, прочитано строк ${n(stats.checksRead ?? 0)}`;
  } else if (stats.checksPhase) {
    checks = "Чеки: идёт полный проход";
  } else {
    checks = "Чеки: ещё не читались";
  }
  return [dates, checks];
}
