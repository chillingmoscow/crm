import type { GuestPortrait } from "../guests/portrait.ts";

/**
 * Какой это визит гостя — у сидящего сегодня резерва: «седьмой визит».
 *
 * `stats.visits` из дня «Резервов» для этого не годится: там только резервы, а гость мог
 * ходить годами по чекам Quick Resto — вышло бы «второй визит» у завсегдатая. Счёт берём из
 * портрета (`came`, миграция 493): дни с чеками и резервами заведения, один день — один визит.
 */
export function currentVisitNumber(
  portrait: Pick<GuestPortrait, "came" | "lastVisits" | "visitDays">, businessDate: string,
): number | null {
  // Сегодняшний визит уже в счёте, только если он последний в списке. Его там нет (отметку
  // только что поставили, резерв записан на другого гостя) — номер был бы на единицу меньше.
  // День из Notion в `came` входит не всегда — по нему номер не называем.
  const last = portrait.lastVisits[0];
  if (!last || last.date !== businessDate || last.kind === "notion") return null;
  // «Последний визит» из Notion — одна дата за всю прежнюю историю: сколько раз гость приходил до
  // неё, неизвестно, и «второй визит» у завсегдатая был бы неправдой. Notion виден в списке
  // последних дней, а если счёт с ним разошёлся — по разнице числа дней. После пяти новых визитов он из списка
  // уходит, и номер снова виден — по известным визитам (так написано и в справке).
  if (portrait.visitDays !== portrait.came || portrait.lastVisits.some((v) => v.kind === "notion")) return null;
  return portrait.came > 0 ? portrait.came : null;
}

const ORDINALS = ["первый", "второй", "третий", "четвёртый", "пятый", "шестой", "седьмой", "восьмой", "девятый", "десятый"];

/** «седьмой визит», после десятого — «12-й визит». */
export function visitOrdinalText(n: number): string {
  return `${ORDINALS[n - 1] ?? `${n}-й`} визит`;
}
