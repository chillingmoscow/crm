import type { GuestConfiguration } from "./types.ts";

type QrStats = NonNullable<GuestConfiguration["qrStats"]>;

/** Задание чтения гостей ещё идёт (ждёт очереди, читает или сохраняет). */
export function guestReadLive(job: GuestConfiguration["job"] | undefined): boolean {
  return job?.state === "pending" || job?.state === "running";
}

const n = (v: number) => v.toLocaleString("ru-RU");

function format(d: Date, opts: Intl.DateTimeFormatOptions, timeZone?: string | null) {
  try {
    return new Intl.DateTimeFormat("ru-RU", { ...opts, ...(timeZone ? { timeZone } : {}) }).format(d);
  } catch {
    // Пояс, которого не знает браузер, — пояс браузера.
    return new Intl.DateTimeFormat("ru-RU", opts).format(d);
  }
}

/** Дата в поясе заведения: «30.11». */
export function venueDay(iso: string, timeZone?: string | null): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "" : format(at, { day: "2-digit", month: "2-digit" }, timeZone);
}

/** Время в поясе заведения: «21:46», а не сегодня — «30.11, 21:46». */
export function venueTime(iso: string, timeZone?: string | null, now: Date = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const time = format(at, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, timeZone);
  const day = venueDay(iso, timeZone);
  return day === venueDay(now.toISOString(), timeZone) ? time : `${day}, ${time}`;
}

/**
 * Строка состояния «Обновить базу»: «В очереди с 21:46» → «Читаю клиентов Quick Resto: 1 200 ·
 * проход 1/2» → «Сохраняю 2 000 из 5 753» → «Готово 21:56». `tone: "error"` — задание
 * закончилось ошибкой или ждёт повтора после сбоя. null — заданий ещё не было.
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
 * `clients` — клиентов в последнем сохранённом чтении базы. Пусто — сборка базы раньше 469.
 */
export function guestQrStatsLines(stats: QrStats | undefined, clients: number, timeZone?: string | null): string[] {
  if (!stats) return [];
  const dates = `Даты регистрации: прочитано ${n(stats.dated)}${clients > 0 ? ` из ${n(clients)}` : ""}`;
  let checks: string;
  if (stats.checksFullAt) {
    checks = `Чеки: полный проход завершён ${venueDay(stats.checksFullAt, timeZone)}`;
  } else if (stats.checksPhase === "backfill" && (stats.checksRead ?? 0) > 0) {
    checks = `Чеки: идёт полный проход, прочитано строк ${n(stats.checksRead ?? 0)}`;
  } else if (stats.checksPhase) {
    checks = "Чеки: идёт полный проход";
  } else {
    checks = "Чеки: ещё не читались";
  }
  return [dates, checks];
}
