/**
 * «Отметить приход» на рабочей станции: фраза результата и время отметки.
 * Чистый модуль — гоняется под `node --test`.
 */

export type CheckInResult = {
  status: "marked" | "already";
  /** Время отметки «HH:MM» по часам заведения. */
  time: string;
  /** Имя отметившегося; пустое — без имени. */
  name: string;
  gender: string | null;
};

/**
 * Событие окна: на станции отметили приход. «Смена сейчас» по нему
 * перечитывает себя сразу, не дожидаясь минутного обновления.
 */
export const CHECK_IN_EVENT = "ws:checked-in";

/** «Отмечено, 19:52, Иван» («Отмечена» для женского рода) или «Вы уже отметились в 19:52». */
export function checkInMessage(r: CheckInResult): string {
  if (r.status === "already") return `Вы уже отметились в ${r.time}`;
  const verb = r.gender === "female" ? "Отмечена" : "Отмечено";
  const name = r.name.trim();
  return name ? `${verb}, ${r.time}, ${name}` : `${verb}, ${r.time}`;
}

/** Время отметки по часам заведения, «HH:MM». */
export function checkInClock(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: timezone,
  }).format(new Date(iso));
}
