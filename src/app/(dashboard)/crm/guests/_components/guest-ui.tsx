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
