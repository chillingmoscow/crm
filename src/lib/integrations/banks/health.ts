import { countRu, pluralRu } from "../../format/plural.ts";
import { moscowDay } from "./normalize.ts";
import type { BankConnectionView, BankDayRow, BankProvider } from "./types.ts";

export const BANK_NAMES: Record<BankProvider, string> = { tbank: "Т‑Банк", sber: "Сбер" };

/** Проход идёт раз в 15 минут; трёх часов без успеха достаточно, чтобы короткий сбой банка прошёл сам. */
const STALE_MS = 3 * 3600_000;
/** Client secret Сбера меняется сам за 15 дней до срока: осталась неделя — значит, не получается. */
const SECRET_WARN_DAYS = 7;
const CERTIFICATE_WARN_DAYS = 30;
const SECRET_UNKNOWN_MS = 48 * 3600_000;

export type BankHealth = {
  label: string;
  tone: "success" | "warning" | "neutral";
  /** Что показать на главной и плашкой на экране; null — всё в порядке или на паузе. */
  alert: { text: string; urgent: boolean } | null;
};

type Input = Pick<BankConnectionView, "provider" | "status" | "error_kind" | "failing_since" | "completed_at" | "last_synced_at" | "secret_expires_on" | "certificate_expires_on" | "verified_at">;

function daysLeft(day: string | null, today: string): number | null {
  return day ? Math.round((Date.parse(day) - Date.parse(today)) / 86400_000) : null;
}

function expiry(name: string, left: number | null, warn: number, what = name): { text: string; urgent: boolean } | null {
  if (left === null || left > warn) return null;
  if (left < 0) return { text: `истёк ${name}`, urgent: true };
  return { text: left === 0 ? `${what} действует последний день` : `${what} действует ещё ${countRu(left, "день", "дня", "дней")}`, urgent: left <= 2 };
}

/** Одно правило для карточки, экрана и главной. От самого важного к менее важному. */
export function bankHealth(c: Input, problemDays: number, now: Date): BankHealth {
  const name = BANK_NAMES[c.provider];
  const today = moscowDay(now);
  const alert = (text: string, urgent: boolean) => ({ text: `${name}: ${text}`, urgent });
  const old = (at: string | null) => at !== null && now.getTime() - Date.parse(at) > STALE_MS;

  if (c.status === "paused") return { label: "Приостановлено", tone: "neutral", alert: null };
  if (c.status === "unverified")
    // Работавшее подключение после замены ключей молча стоять не должно.
    return { label: "Не проверено", tone: "warning", alert: c.last_synced_at ? alert("новые ключи не проверены, выписка не загружается", true) : null };
  if (c.error_kind === "access") return { label: "Нет доступа", tone: "warning", alert: alert("нет доступа к счёту, проверьте ключи", true) };
  if (old(c.failing_since) || old(c.last_synced_at)) return { label: "Не обновляется", tone: "warning", alert: alert("выписка не обновляется больше трёх часов", true) };

  const soon = [
    expiry("Client secret", daysLeft(c.secret_expires_on, today), SECRET_WARN_DAYS, "Client secret не обновился сам и"),
    // Введённый владельцем секрет меняем в первый же день; срока нет и на третий — банк не даёт.
    c.provider === "sber" && !c.secret_expires_on && c.verified_at && now.getTime() - Date.parse(c.verified_at) > SECRET_UNKNOWN_MS
      ? { text: "Client secret не обновился сам, проверьте его срок в кабинете банка", urgent: false } : null,
    expiry("сертификат", daysLeft(c.certificate_expires_on, today), CERTIFICATE_WARN_DAYS),
  ].filter((x) => x !== null).sort((a, b) => Number(b.urgent) - Number(a.urgent));
  if (soon[0]?.urgent) return { label: "Срок ключей", tone: "warning", alert: alert(soon[0].text, true) };
  const calm: BankHealth =
    problemDays > 0 ? { label: "Не сходится", tone: "warning", alert: alert(`${countRu(problemDays, "день", "дня", "дней")} ${pluralRu(problemDays, "не сходится", "не сходятся", "не сходятся")} с выпиской банка`, false) }
    : soon[0] ? { label: "Срок ключей", tone: "warning", alert: alert(soon[0].text, false) }
    : !c.completed_at ? { label: "Загружается история", tone: "neutral", alert: null }
    : { label: "Работает", tone: "success", alert: null };
  if (c.status !== "error") return calm;
  // Сбой свежий, на главную рано. Но «Работает» рядом с текстом ошибки было бы неправдой.
  return c.error_kind === "temporary" ? { ...calm, label: "Ждём ответа банка", tone: "neutral" } : { ...calm, label: "Сбой загрузки", tone: "warning" };
}

/** Чем день не сошёлся — словами для владельца. */
export const DAY_PROBLEM_TEXT = {
  turnover: "Приход или расход отличается от цифр банка",
  balance: "Остаток на конец дня не равен остатку на начало с учётом операций",
  opening: "Остаток на начало дня не равен остатку на конец прошлого",
} as const;

type DayFigures = Pick<BankDayRow, "problem" | "final" | "bank_opening" | "bank_closing" | "bank_income" | "bank_expense">;

/** «Сходится» — только если банк назвал обороты и остатки: иначе сверять было не с чем. */
export function bankDayStatus(d: DayFigures): { label: string; tone: "success" | "warning" | "neutral" } {
  if (d.problem) return { label: "Не сходится", tone: "warning" };
  if (!d.final) return { label: "День идёт", tone: "neutral" };
  if ([d.bank_opening, d.bank_closing, d.bank_income, d.bank_expense].some((v) => v === null)) return { label: "Не проверено", tone: "neutral" };
  return { label: "Сходится", tone: "success" };
}
