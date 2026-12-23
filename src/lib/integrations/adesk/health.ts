import type { AdeskMirror } from "./types.ts";

/** Проход идёт раз в 15 минут; трёх часов без успеха достаточно, чтобы короткий сбой прошёл сам. */
const STALE_MS = 3 * 3600_000;

export type AdeskHealth = { label: string; tone: "success" | "warning" | "neutral"; alert: string | null };

/** Одно правило для карточки интеграций и экрана, от самого важного. */
export function adeskHealth(m: AdeskMirror, now: Date): AdeskHealth {
  const old = (at: string | null) => at !== null && now.getTime() - Date.parse(at) > STALE_MS;
  if (!m.enabled) return { label: "Выключено", tone: "neutral", alert: null };
  if (m.error_kind === "access") return { label: "Нет доступа", tone: "warning", alert: "Adesk отклонил ключ доступа, данные не обновляются" };
  if (old(m.failing_since) || old(m.last_synced_at)) return { label: "Не обновляется", tone: "warning", alert: "Данные Adesk не обновляются больше трёх часов" };
  if (m.problem_since) return { label: "Не сходится", tone: "warning", alert: "Остатки или число операций отличаются от Adesk" };
  if (m.last_error) return { label: m.error_kind === "temporary" ? "Ждём ответа Adesk" : "Сбой загрузки", tone: m.error_kind === "temporary" ? "neutral" : "warning", alert: null };
  if (!m.full_read_at) return { label: "Загружается история", tone: "neutral", alert: null };
  if (!m.matched_at) return { label: "Сверяется", tone: "neutral", alert: null };
  return { label: "Работает", tone: "success", alert: null };
}

/** «Сходится» — только если сверка была. */
export function accountStatus(a: { amount: number; our_amount: number | null }): { label: string; tone: "success" | "warning" | "neutral" } {
  if (a.our_amount === null) return { label: "Ещё не сверяли", tone: "neutral" };
  return Number(a.our_amount) === Number(a.amount) ? { label: "Сходится", tone: "success" } : { label: "Не сходится", tone: "warning" };
}
