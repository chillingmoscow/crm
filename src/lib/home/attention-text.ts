/**
 * Тексты пунктов очереди «Требует внимания» на главной. Чистые функции —
 * склонения проверяет `node --test`, а серверный сбор данных
 * (`attention.ts`) остаётся без текстовой логики.
 */

import { countRu, pluralRu } from "../format/plural.ts";
import type { ActKind } from "../stock/acts/form.ts";
import type { InboxParts } from "../../types/finance.ts";

/** Источник пункта очереди. Порядок массива — порядок в очереди. */
export const ATTENTION_KINDS = [
  "quickresto_sync",
  "bank_statements",
  "finance_inbox",
  "unassigned_shifts",
  "attendance",
  "shiftless_marks",
  "payroll_comments",
  "candidates",
  "inventory_acts",
  "stock_writeoffs",
  "stock_cooking",
  "stock_processing",
  "stock_supplies",
  "writeoff_payers",
  "payout_plan",
  "medical_books",
  "station_pins",
  "telegram_chats",
] as const;
export type AttentionKind = (typeof ATTENTION_KINDS)[number];

export type AttentionItem = {
  kind: AttentionKind;
  /** Сколько дел за пунктом (в заголовке очереди — сумма). У состояний (сбой, план) — 1. */
  count: number;
  /** Просрочено или мешает работать: красный значок и место в начале очереди. */
  urgent: boolean;
  title: string;
  detail: string | null;
  href: string;
  /** Подпись кнопки действия: глагол. */
  action: string;
};

/** Срочное — первым; внутри каждой части порядок источников сохраняется. */
export function urgentFirst(items: readonly AttentionItem[]): AttentionItem[] {
  return [...items.filter((i) => i.urgent), ...items.filter((i) => !i.urgent)];
}

/** Подключения банков: одно — текстом самой беды, несколько — числом и перечнем. */
export function bankStatementsText(alerts: readonly string[]): { title: string; detail: string | null } {
  if (alerts.length === 1) return { title: alerts[0], detail: null };
  return { title: `Банковские выписки: ${countRu(alerts.length, "подключение требует", "подключения требуют", "подключений требуют")} внимания`, detail: alerts.join("; ") };
}

const MONTHS_GENITIVE = [
  "январь", "февраль", "март", "апрель", "май", "июнь",
  "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь",
];

/** «3 платежа ждут разбора»; с карточками выплат (сверка, KPI, перенос) — «3 дела ждут разбора». */
export function financeInboxTitle({ payments, official, payouts }: InboxParts): string {
  const count = payments + official + payouts;
  const what = payouts > 0 ? countRu(count, "дело", "дела", "дел") : countRu(count, "платёж", "платежа", "платежей");
  return `${what} ${pluralRu(count, "ждёт", "ждут", "ждут")} разбора`;
}

/**
 * Что в очереди «На разбор» срочного. Только просроченные платежи — «Из них 2 просрочены»;
 * с зарплатой каждая часть названа отдельно, чтобы число просроченных не читалось как всё срочное.
 */
export function financeInboxDetail({ payments, overdue, official, payouts, urgentPayouts }: InboxParts): string {
  if (official + urgentPayouts > 0)
    return [
      overdue > 0 && countRu(overdue, "платёж просрочен", "платежа просрочены", "платежей просрочено"),
      official > 0 &&
        countRu(official, "официальная выплата не проведена", "официальные выплаты не проведены", "официальных выплат не проведено"),
      urgentPayouts > 0 &&
        countRu(urgentPayouts, "выплата зарплаты не завершена", "выплаты зарплаты не завершены", "выплат зарплаты не завершено"),
    ].filter(Boolean).join(", ");
  return (
    overdueDetail(overdue, payments + payouts) ??
    (payouts === 0
      ? "Ожидаемые платежи, по которым нужно решение"
      : payments === 0
        ? "Выплаты зарплаты, по которым нужно решение"
        : "Платежи и выплаты зарплаты, по которым нужно решение")
  );
}

/** «2 новые анкеты кандидатов». */
export function candidatesTitle(count: number): string {
  return `${countRu(count, "новая анкета", "новые анкеты", "новых анкет")} кандидатов`;
}

/** «Из них 2 просрочены» / `null`, если просроченных нет. */
export function overdueDetail(overdue: number, total: number): string | null {
  if (overdue <= 0) return null;
  const word = pluralRu(overdue, "просрочен", "просрочены", "просрочены");
  return overdue >= total ? (total === 1 ? "Срок уже прошёл" : "Все просрочены") : `Из них ${overdue} ${word}`;
}

/** «Из них сегодня 2», когда все сегодняшние — «Сегодня», без сегодняшних — «На ближайшие 3 дня». */
export function unassignedShiftsDetail(today: number, total: number, days: number): string {
  if (today <= 0) return nextDaysText(days);
  return today >= total ? "Сегодня" : `Из них сегодня ${today}`;
}

/** «4 смены без сотрудника». */
export function unassignedShiftsTitle(count: number): string {
  return `${countRu(count, "смена", "смены", "смен")} без сотрудника`;
}

/** «На ближайшие 3 дня». */
export function nextDaysText(days: number): string {
  return `На ${pluralRu(days, "ближайший", "ближайшие", "ближайшие")} ${countRu(days, "день", "дня", "дней")}`;
}

/** «3 выхода ждут проверки». */
export function attendanceTitle(count: number): string {
  return `${countRu(count, "выход ждёт", "выхода ждут", "выходов ждут")} проверки`;
}

/** «2 акта инвентаризации не проведены». */
export function inventoryActsTitle(count: number): string {
  return `${countRu(count, "акт", "акта", "актов")} инвентаризации ${pluralRu(count, "не проведён", "не проведены", "не проведены")}`;
}

const ACTS_OF: Record<ActKind, string> = { writeoff: "списаний", cooking: "приготовлений", processing: "переработок", supply: "накладных" };

/** «Не проведено списаний: 5» — акты одного вида из Sheerly, ждущие проведения. */
export function stockActsTitle(count: number, kind: ActKind): string {
  return `Не проведено ${ACTS_OF[kind]}: ${count.toLocaleString("ru-RU")}`;
}

/** «Не выбрано, кто платит за списания: 3» — проведённые акты, по которым не понять плательщика. */
export function unassignedWriteoffsTitle(count: number): string {
  return `Не выбрано, кто платит за списания: ${count.toLocaleString("ru-RU")}`;
}

/** «67 за ноябрь, 37 за декабрь. Без этого удержание не посчитать». */
export function unassignedWriteoffsDetail(months: readonly { month: string; count: number }[]): string {
  const parts = months.map(
    (m) => `${m.count.toLocaleString("ru-RU")} за ${MONTHS_GENITIVE[Number(m.month.slice(5, 7)) - 1] ?? "месяц"}`,
  );
  return `${parts.join(", ")}. Без этого удержание не посчитать`;
}

/** Календарная дата `YYYY-MM-DD` момента в поясе. */
function zonedDay(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

/**
 * «Самый старый: вчера, 23:10»: когда оформлен самый старый непроведённый акт, по поясу
 * заведения. Сегодня и вчера — словом, раньше — датой («17 декабря, 00:30»).
 */
export function stockActsOldestDetail(
  oldestAt: string | null,
  now: Date,
  timeZone: string,
  kind: ActKind = "writeoff",
): string | null {
  if (!oldestAt) return null;
  const at = new Date(oldestAt);
  if (Number.isNaN(at.getTime())) return null;
  const day = zonedDay(at, timeZone);
  const today = zonedDay(now, timeZone);
  const yesterday = zonedDay(new Date(Date.parse(`${today}T12:00:00Z`) - 24 * 60 * 60 * 1000), "UTC");
  const label =
    day === today
      ? "сегодня"
      : day === yesterday
        ? "вчера"
        : new Intl.DateTimeFormat("ru-RU", { timeZone, day: "numeric", month: "long" }).format(at);
  const time = new Intl.DateTimeFormat("ru-RU", { timeZone, hour: "2-digit", minute: "2-digit" }).format(at);
  return `${kind === "supply" ? "Самая старая" : "Самый старый"}: ${label}, ${time}`;
}

/** «Из них 1 ждёт проверки» / `null`, если проверки никто не ждёт. */
export function inventoryReviewDetail(ready: number, total: number): string | null {
  if (ready <= 0) return null;
  const waits = pluralRu(ready, "ждёт", "ждут", "ждут");
  return ready === total ? `${ready === 1 ? "Акт" : "Все"} ${waits} проверки` : `Из них ${ready} ${waits} проверки`;
}

/** «вторая выплата за ноябрь». */
export function payoutName(month: string, payoutNo: number): string {
  const name = MONTHS_GENITIVE[Number(month.slice(5, 7)) - 1] ?? "месяц";
  return `${payoutNo === 2 ? "вторая" : "первая"} выплата за ${name}`;
}

/** Медкнижки сотрудников, которым она нужна по должности. */
export type MedicalBooksSummary = {
  /** «Нет». */
  missing: string[];
  /** Срок «Действует до» прошёл. */
  expired: string[];
  /** Истекает в ближайшие 30 дней. */
  soon: string[];
};

/** «3 сотрудника без медкнижки, 1 просроченная медкнижка». */
export function medicalBooksTitle(s: MedicalBooksSummary): string {
  const parts = [
    s.missing.length ? `${countRu(s.missing.length, "сотрудник", "сотрудника", "сотрудников")} без медкнижки` : "",
    s.expired.length ? countRu(s.expired.length, "просроченная медкнижка", "просроченные медкнижки", "просроченных медкнижек") : "",
  ].filter(Boolean);
  if (parts.length) return parts.join(", ");
  return `${countRu(s.soon.length, "медкнижка истекает", "медкнижки истекают", "медкнижек истекают")} в ближайшие 30 дней`;
}

/** Кто именно (первые три) и что ещё в очереди: «Гамлет, Дмитрий и ещё 4. У 1 истекает в ближайшие 30 дней». */
export function medicalBooksDetail(s: MedicalBooksSummary): string | null {
  const urgent = [...s.missing, ...s.expired];
  const named = urgent.length ? urgent : s.soon;
  const names = named.length > 3 ? `${named.slice(0, 3).join(", ")} и ещё ${named.length - 3}` : named.join(", ");
  const extra = urgent.length && s.soon.length ? `У ${s.soon.length} истекает в ближайшие 30 дней` : "";
  return [names, extra].filter(Boolean).join(". ") || null;
}

/** «8 сотрудникам». */
export function peopleDative(count: number): string {
  return `${count.toLocaleString("ru-RU")} ${count % 10 === 1 && count % 100 !== 11 ? "сотруднику" : "сотрудникам"}`;
}

/** Первая буква заглавная: «вторая выплата» → «Вторая выплата». */
export function capitalize(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

/** «Нет ПИНа для рабочей станции: 3». */
export function stationPinsTitle(count: number): string {
  return `Нет ПИНа для рабочей станции: ${count.toLocaleString("ru-RU")}`;
}

/** «Расхождения в чатах: 3 сотрудника». */
export function telegramChatsTitle(count: number): string {
  return `Расхождения в чатах: ${countRu(count, "сотрудник", "сотрудника", "сотрудников")}`;
}

/** Первые три имени и сколько ещё: «Анна, Борис, Вера и ещё 2». */
export function namesPreview(names: readonly string[]): string | null {
  if (!names.length) return null;
  return names.length > 3 ? `${names.slice(0, 3).join(", ")} и ещё ${names.length - 3}` : names.join(", ");
}

/** К чему комментарий сотрудника: «к штрафу» и «к штрафам». Остальные записи — общим словом. */
const COMMENT_TO: Record<string, readonly [string, string]> = {
  deduction: ["к штрафу", "к штрафам"],
  warning: ["к предупреждению", "к предупреждениям"],
  bonus: ["к премии", "к премиям"],
  allowance: ["к надбавке", "к надбавкам"],
};
const COMMENT_TO_OTHER = ["к начислению или удержанию", "к начислениям и удержаниям"] as const;
/** Комментарий бывает до 4000 знаков: на главной — начало, целиком он в карточке записи. */
const COMMENT_PREVIEW = 140;

export type OpenComment = { name: string; kind: string; body: string };

/** «Комментарий к штрафу ждёт ответа», «3 комментария к штрафам ждут ответа». */
export function payrollCommentsTitle(comments: readonly OpenComment[]): string {
  const kinds = new Set(comments.map((c) => c.kind));
  const [one, many] = (kinds.size === 1 && COMMENT_TO[comments[0].kind]) || COMMENT_TO_OTHER;
  if (comments.length === 1) return `Комментарий ${one} ждёт ответа`;
  return `${countRu(comments.length, "комментарий", "комментария", "комментариев")} ${many} ${pluralRu(comments.length, "ждёт", "ждут", "ждут")} ответа`;
}

/** Один — «Иван: „текст“», несколько — имена (человек с двумя комментариями назван один раз). */
export function payrollCommentsDetail(comments: readonly OpenComment[]): string | null {
  if (comments.length !== 1) return namesPreview([...new Set(comments.map((c) => c.name))]);
  const text = comments[0].body.replace(/\s+/g, " ").trim();
  const cut = text.slice(0, COMMENT_PREVIEW);
  // Обрезаем по слову; сплошной текст без пробелов — по знаку.
  const short = text.length > COMMENT_PREVIEW ? `${cut.replace(/\s+\S*$/, "")}…` : text;
  return `${comments[0].name}: «${short}»`;
}
