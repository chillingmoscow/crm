/**
 * Что сделать с подтверждённым Telegram ID: записать ли его и какой прежний
 * аккаунт убрать из чатов. `…TakenBy` — id людей организации (сотрудников и
 * подменных), у которых записан новый или прежний ID; сам человек не мешает.
 */
export function planTelegramLink({ next, current, nextTakenBy, currentTakenBy, userId }: {
  next: string;
  current: string | null;
  nextTakenBy: string[];
  currentTakenBy: string[];
  userId: string;
}): { error: string } | { write: boolean; removeOld: string | null } {
  const byOther = (ids: string[]) => ids.some((id) => id !== userId);
  if (byOther(nextTakenBy)) return { error: "Этот Telegram уже подключён у другого сотрудника" };
  const old = current?.trim() || null;
  if (old === next) return { write: false, removeOld: null };
  // Общий с коллегой ID не трогаем: из чатов вылетел бы он. Не число — исключать некого.
  const removable = old !== null && /^\d{1,15}$/.test(old) && !byOther(currentTakenBy);
  return { write: true, removeOld: removable ? old : null };
}
