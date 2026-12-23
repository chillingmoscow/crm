/**
 * Поздравление в рабочий чат с главной («Праздники недели»). Текст — заготовка: человек правит
 * его в окне. Возраст не пишем, род глаголов обходим: пол в карточке часто не заполнен.
 */

import { countRu } from "../format/plural.ts";
import type { Celebration } from "./today.ts";

export const GREETING_MAX = 1000;

export function greetingText(c: Pick<Celebration, "kind" | "name" | "years">): string {
  if (c.kind === "birthday")
    return `🎂 ${c.name}, с днём рождения!\n\nЗдоровья, радости и побольше поводов улыбаться. Спасибо, что ты с нами!`;
  return `🎉 ${c.name}, сегодня ${countRu(c.years ?? 1, "год", "года", "лет")}, как ты в нашей команде!\n\nСпасибо за твою работу. Рады быть рядом!`;
}

/** Последняя сегодняшняя попытка поздравить: по ней окно предупреждает, а сервер ловит чужую отправку. */
export type GreetingAttempt = {
  /** Момент записи в журнале — по нему сервер сверяет, что видел человек. */
  at: string;
  /** «14:05» по часам заведения. */
  time: string;
  /** Telegram не ответил: сообщение могло дойти, а могло и нет. */
  unconfirmed: boolean;
};

/** `rows` — записи журнала о человеке за сегодня, новые первыми. */
export function lastGreeting(
  rows: readonly { created_at: string; details: { kind?: string; unconfirmed?: boolean } | null }[],
  kind: Celebration["kind"],
  timeZone: string,
): GreetingAttempt | null {
  const row = rows.find((r) => r.details?.kind === kind);
  if (!row) return null;
  return {
    at: row.created_at,
    time: new Date(row.created_at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone }),
    unconfirmed: row.details?.unconfirmed === true,
  };
}

/** Предупреждение в окне перед повторной отправкой. */
export function greetingNotice({ time, unconfirmed }: GreetingAttempt): string {
  return unconfirmed
    ? `Поздравление отправляли сегодня в ${time}, но Telegram не подтвердил отправку. Проверьте чат, прежде чем поздравлять ещё раз`
    : `Поздравление уже отправили в чат сегодня в ${time}`;
}

/** Отказ, если после открытия окна поздравил кто-то ещё; `seenAt` — попытка, которую видел человек. */
export function greetingConflict(last: GreetingAttempt | null, seenAt: string | null): string | null {
  if (!last || last.at === seenAt) return null;
  return `Пока окно было открыто, поздравление отправили в ${last.time}. Ваше сообщение не ушло. Проверьте чат`;
}
