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
