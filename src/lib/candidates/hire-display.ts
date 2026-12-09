import type { HiringOptions } from "./types";

type Rule = HiringOptions["roles"][number]["rules"][number];

/**
 * Анкета хранит имя по-русски: «Фамилия Имя Отчество». В карточку сотрудника
 * фамилия идёт отдельно, а имя с отчеством — в поле имени (как в карточке).
 * Одно слово считаем именем: фамилию человек допишет сам.
 */
export function splitFullName(fullName: string): { first: string; last: string } {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { first: parts[0] ?? "", last: "" };
  return { last: parts[0], first: parts.slice(1).join(" ") };
}

const rub = (n: number) =>
  `${new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(n)} ₽`;

const BASIS: Record<string, string> = {
  turnover: "вся выручка",
  hookah: "продажи кальянов",
  bar: "продажи бара",
};

/** Строки «Условий должности» для окна найма: только то, что реально начисляется. */
export function ruleLines(rule: Rule): { label: string; value: string }[] {
  const lines: { label: string; value: string }[] = [];
  const cfg = rule.config as Record<string, unknown>;
  const rate = (count: string, key: "base" | "percent") => {
    const values = Object.values(rule.rates[count] ?? {}).map((d) => d?.[key] ?? null);
    const known = values.filter((v): v is number => v !== null);
    if (!known.length) return null;
    const min = Math.min(...known);
    const max = Math.max(...known);
    return min === max ? { min, max, same: true } : { min, max, same: false };
  };
  const fmt = (r: NonNullable<ReturnType<typeof rate>>, f: (n: number) => string) =>
    r.same ? f(r.min) : `${f(r.min)}–${f(r.max)}`;
  if (cfg.shift_pay !== false) {
    const solo = rate("1", "base");
    const duo = rate("2", "base");
    if (solo || duo) {
      const parts = [
        solo && Math.max(solo.max, 0) > 0 ? `в одиночку ${fmt(solo, rub)}` : null,
        duo && Math.max(duo.max, 0) > 0 ? `вдвоём ${fmt(duo, rub)}` : null,
      ].filter(Boolean);
      if (parts.length) lines.push({ label: "Выход за смену", value: parts.join(", ") });
    }
  }
  const pSolo = rate("1", "percent");
  const pDuo = rate("2", "percent");
  const percent = [pSolo, pDuo].find((r) => r && r.max > 0);
  if (percent) {
    const parts = [
      pSolo && pSolo.max > 0 ? `в одиночку ${fmt(pSolo, (n) => `${n}%`)}` : null,
      pDuo && pDuo.max > 0 ? `вдвоём ${fmt(pDuo, (n) => `${n}%`)}` : null,
    ].filter(Boolean);
    const basis = BASIS[String(cfg.basis ?? "")];
    lines.push({ label: "Процент", value: parts.join(", ") + (basis ? ` (${basis})` : "") });
  }
  const food = Number(cfg.food_amount ?? 0);
  if (food > 0) lines.push({ label: "Питание за выход", value: rub(food) });
  if (cfg.tips === true) lines.push({ label: "Чаевые", value: "участвует в распределении" });
  if (cfg.experience === true) lines.push({ label: "Надбавка за стаж", value: "есть" });
  if (!lines.length && !(Number(rule.monthly_amount) > 0))
    lines.push({ label: "Оплата", value: "ставки не заданы" });
  return lines;
}
