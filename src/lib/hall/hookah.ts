import type { ReservationState } from "./types.ts";

/**
 * «Кальян к приходу» (482, 485, 486). Хостес при резерве пишет, что приготовить (обязательно,
 * можно «как всегда»); за `HOOKAH_LEAD_MIN` минут до начала станция напоминает мастеру, а
 * карточка стола и мини-карточка резерва держат отметку «Кальян к приходу». Отметка одна:
 * «Передал(а)» на станции (`crm_hall_alert_ack`, только поставить) или галочка на столе
 * (`crm_hall_hookah_handed`, как пропуск — поставить и снять); она привязана к началу резерва:
 * перенос — снова не передан.
 *
 * Пока гостей ждут, метка видна и переданная (тихая «Кальян передан» — её можно снять). Гости
 * сели — непереданный кальян держит метку (его могут ещё готовить), переданный уходит.
 * Резерв закрыт, отменён, не пришли — метки нет.
 */

/** За столько минут до начала резерва напоминание появляется на станции (и у следующего резерва стола). */
export const HOOKAH_LEAD_MIN = 15;

/** Старые резервы, где «что приготовить» не записано (вариант убран 01.12.2026). */
export const HOOKAH_MASTER_CHOICE = "На выбор мастера";

export type HookahState = { prepare: boolean; mix: string | null; handed: boolean };

type HookahSubject = { state: ReservationState; startMin: number; hookah: HookahState | null };

/** «Что приготовить» для показа; пусто (старые резервы) — «На выбор мастера». */
export function hookahMixText(mix: string | null | undefined): string {
  return mix?.trim() || HOOKAH_MASTER_CHOICE;
}

/** Ошибка поля «Что приготовить»: при включённом кальяне оно обязательно. */
export function hookahMixError(prepare: boolean, mix: string): string | null {
  return prepare && !mix.trim() ? "Укажите, что приготовить. Если гость не уточнил — «как всегда»" : null;
}

/**
 * Показать отметку «Кальян к приходу» у резерва: сегодня, кальян включён; ждём гостей (и
 * переданный — снять можно) или они сидят, а кальян не передан. `main` — резерв в теле
 * карточки стола (отметка видна сразу); следующий резерв стола — за `HOOKAH_LEAD_MIN` минут.
 */
export function showHookahMark(r: HookahSubject, nowMin: number, isToday: boolean, main: boolean): boolean {
  if (!isToday || !r.hookah?.prepare) return false;
  if (r.state === "seated") return !r.hookah.handed;
  if (r.state !== "booked") return false;
  return main || nowMin >= r.startMin - HOOKAH_LEAD_MIN;
}

/** Отказ права из общей проверки «Резервов» (432) говорит «брони» — на экране слово «резерв». */
export function hookahRightText(message: string): string {
  return message.replace("Нет права менять брони", "Нет права менять резервы");
}

/** Резерв, чью отметку кальяна показывает карточка стола: сначала резерв в теле, потом следующий. */
export function hookahCardFor<R extends HookahSubject>(main: R | null, following: R | null, nowMin: number, isToday: boolean): R | null {
  if (main && showHookahMark(main, nowMin, isToday, true)) return main;
  if (following && showHookahMark(following, nowMin, isToday, false)) return following;
  return null;
}
