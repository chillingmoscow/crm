import { pluralRu } from "../format/plural.ts";
import type { AutomationSettings } from "./automation-settings";

/**
 * Что показать в строке настройки оплаты: коротко, какое правило действует.
 * Каждый элемент массива — отдельная строка текста.
 */

const number = (n: number) => n.toLocaleString("ru-RU", { maximumFractionDigits: 2 });
// Неразрывный пробел: рубль не отрывается от суммы при переносе.
const rub = (n: number) => `${number(n)}\u00a0₽`;
const count = (n: number, one: string, few: string, many: string) =>
  `${number(n)} ${pluralRu(n, one, few, many)}`;

export type LatenessRule = {
  late_grace: number;
  late_step: number;
  late_amount: number;
  late_max: number;
  late_tiers?: { minutes: number; amount: number }[] | null;
};

export function latenessSummary(rule: LatenessRule): string[] {
  const tiers = rule.late_tiers ?? [];
  const formula = `${rub(rule.late_amount)} за каждые ${number(rule.late_step)} мин`;
  const parts = [
    ...(rule.late_grace > 0 ? [`до ${rule.late_grace} мин предупреждение`] : []),
    ...tiers.map((t) => `до ${t.minutes} мин ${rub(t.amount)}`),
    `${tiers.length || rule.late_grace > 0 ? "дольше " : ""}${formula}`,
  ];
  const line = parts.join(", ");
  return [line[0].toUpperCase() + line.slice(1), `Не больше ${rub(rule.late_max)} за смену`];
}

export function warningsSummary(steps: { count: number; amount: number }[]): string {
  if (!steps.length) return "Предупреждения копятся без штрафа";
  return `За месяц: ${steps.map((s) => `${count(s.count, "предупреждение", "предупреждения", "предупреждений")} — ${rub(s.amount)}`).join(", ")}`;
}

export function medicalSummary(m: AutomationSettings["medical"]): string[] {
  const fines = [
    ...(m.submission_fine ? [`нет книжки через ${m.submission_after_hire_months} мес. — ${rub(m.submission_amount)}`] : []),
    ...(m.expiry_fine ? [`просрочка — ${rub(m.expiry_amount)}`] : []),
  ];
  return [
    m.reminders
      ? `Напоминаем через ${count(m.reminder_after_hire_days, "день", "дня", "дней")} после приёма и за ${count(m.reminder_before_expiry_days, "день", "дня", "дней")} до окончания`
      : "Не напоминаем",
    fines.length ? `Штраф: ${fines.join(", ")}` : "Штрафов нет",
    m.reimbursement
      ? `Компенсация ${rub(m.reimbursement_amount)} через ${m.reimbursement_after_exam_months} мес. после обследования`
      : "Компенсации нет",
  ];
}

export function uniformSummary(u: AutomationSettings["uniform"]): string {
  const days = u.payment_days.map(String);
  const list = days.length > 1 ? `${days.slice(0, -1).join(", ")} и ${days.at(-1)}` : days[0];
  return `${count(u.installments, "удержание", "удержания", "удержаний")}, ${list} числа`;
}

export function tasksSummary(t: AutomationSettings["tasks"]): string[] {
  return [
    t.missing_enabled
      ? `Не выполнена: ${t.missing_kind === "warning" ? "предупреждение" : `штраф ${rub(t.missing_amount)}`}`
      : "Невыполненные не учитываем",
    t.extra_reward_enabled
      ? `Перенесённая выполнена: премия ${t.extra_reward_medium === "bonus" ? "бонусами" : "деньгами"}`
      : "За перенесённые премии нет",
  ];
}

export function holidaysSummary(g: AutomationSettings["gifts"]): string {
  return g.holidays.length ? g.holidays.map((h) => h.name.trim()).join(", ") : "Событий пока нет";
}

export function tenureSummary(g: AutomationSettings["gifts"]): string[] {
  if (!g.tenure.length) return ["Порогов пока нет"];
  const days = g.tenure.map((t) => t.days);
  const from = Math.min(...days);
  const to = Math.max(...days);
  const bonus = Math.max(...g.tenure.map((t) => t.amount));
  const discount = Math.max(...g.tenure.map((t) => t.discount_percent));
  return [
    from === to
      ? `Через ${count(from, "день", "дня", "дней")}`
      : `${count(g.tenure.length, "порог", "порога", "порогов")}: от ${number(from)} до ${count(to, "дня", "дней", "дней")}`,
    [
      bonus > 0 ? `бонусов до ${number(bonus)}` : "",
      discount > 0 ? `скидка до ${discount} %` : "",
    ].filter(Boolean).join(", ").replace(/^./, (c) => c.toUpperCase()),
  ].filter(Boolean);
}

/** Имена через запятую; длинный список — первые `limit` и сколько ещё. */
export function namesSummary(names: string[], limit = 4): string {
  if (names.length <= limit) return names.join(", ");
  return `${names.slice(0, limit).join(", ")} и ещё ${names.length - limit}`;
}
