"use client";

const LOGIN_LABEL: Record<string, string> = { telegram: "Telegram", whatsapp: "WhatsApp", instagram: "Instagram" };

/** Значение поля карточки для истории изменений. */
export function showValue(v: unknown): string {
  if (Array.isArray(v))
    return (
      v
        .map((x) =>
          x && typeof x === "object" && "kind" in x && "value" in x
            ? `${LOGIN_LABEL[String((x as { kind: unknown }).kind)] ?? ""}: ${String((x as { value: unknown }).value)}`
            : String(x),
        )
        .join(", ") || "—"
    );
  if (typeof v === "boolean") return v ? "Да" : "Нет";
  return v == null || v === "" ? "—" : String(v);
}

export const dateTime = (v: string) =>
  new Date(v).toLocaleString("ru-RU", {
    dateStyle: "medium",
    timeStyle: "short",
  });

/**
 * «26 ноября» или «26 ноября 2025», если год не нынешний. Рабочая дата
 * (YYYY-MM-DD) — как есть; момент времени — по часам браузера, как журнал.
 */
export function shortDate(date: string, thisYear = new Date().getFullYear()) {
  const dateOnly = date.length === 10;
  const t = new Date(dateOnly ? `${date}T12:00:00Z` : date);
  const year = dateOnly ? t.getUTCFullYear() : t.getFullYear();
  return t.toLocaleDateString("ru-RU", {
    day: "numeric",
    month: "long",
    ...(year !== thisYear ? { year: "numeric" } : {}),
    ...(dateOnly ? { timeZone: "UTC" } : {}),
  });
}
