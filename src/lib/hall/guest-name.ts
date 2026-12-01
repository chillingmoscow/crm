/**
 * Одно правило имени гостя для уведомлений, окон и плашек: первое слово полного имени.
 * Без имени — `null`; чем его заменить, решает фраза («гость», «Гости», «без имени»).
 */
export function firstWord(name: string | null | undefined): string | null {
  return name?.trim().split(/\s+/)[0] || null;
}

/** Имя гостя для уведомлений и окон «Резервов»; без гостя или имени — «гость». */
export const firstName = (g: { name: string } | null) => firstWord(g?.name) ?? "гость";
