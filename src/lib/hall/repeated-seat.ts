/**
 * Повтор посадки с тем же ключом запроса (окно «Разместить» восстановлено после
 * обновления приложения и поправлено): второй посадки нет, база возвращает
 * записанное в первый раз (миграция 479). Подсветка и «Отменить» — по нему:
 * число гостей из базы; гость в базе другой, чем в окне, — без имени (его
 * карточки в окне нет).
 */
export function repeatedSeat<G extends { id: string }>(
  result: { partySize?: number; guestId?: string | null },
  party: number,
  guest: G | null,
): { party: number; guest: G | null } {
  const stored = result.partySize ?? party;
  if (result.guestId === undefined) return { party: stored, guest };
  return { party: stored, guest: guest && guest.id === result.guestId ? guest : null };
}
