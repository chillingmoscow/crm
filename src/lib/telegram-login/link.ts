/** Почему прежний аккаунт бот не убирает: ID записан и у коллеги или это не число. */
export type OldStays = "shared" | "not_numeric" | null;

/**
 * Что сделать с подтверждённым Telegram ID: записать ли его и какой прежний
 * аккаунт убрать из чатов. `…TakenBy` — id людей организации (сотрудников и
 * подменных), у которых записан новый или прежний ID; сам человек не мешает.
 */
export function planTelegramLink({ next, current, nextTakenBy, currentTakenBy, userId, trial = false }: {
  next: string;
  current: string | null;
  nextTakenBy: string[];
  currentTakenBy: string[];
  userId: string;
  /** Пробный вход владельца: проверяем кнопку, подключённый аккаунт не меняем. */
  trial?: boolean;
}): { error: string } | { write: boolean; removeOld: string | null; oldStays: OldStays } {
  const byOther = (ids: string[]) => ids.some((id) => id !== userId);
  if (byOther(nextTakenBy)) return { error: TELEGRAM_TAKEN };
  const old = current?.trim() || null;
  if (old === next) return { write: false, removeOld: null, oldStays: null };
  if (old === null) return { write: true, removeOld: null, oldStays: null };
  if (trial) return { error: TELEGRAM_TRIAL_OTHER };
  // Не число — исключать некого. Общий с коллегой ID не трогаем: из чатов вылетел бы он.
  if (!/^\d{1,15}$/.test(old)) return { write: true, removeOld: null, oldStays: "not_numeric" };
  if (byOther(currentTakenBy)) return { write: true, removeOld: null, oldStays: "shared" };
  return { write: true, removeOld: old, oldStays: null };
}

/** Вход при этом сработал, но аккаунт другой: сменить его — осознанно, в профиле. */
export const TELEGRAM_TRIAL_OTHER =
  "Вы вошли в другой Telegram, не в тот, что записан в вашем профиле. Войдите в тот же или смените его в профиле кнопкой «Подключить другой»";

export const TELEGRAM_TAKEN = "Этот Telegram уже подключён у другого сотрудника";

/** Что осталось доделать после смены аккаунта, или null — доделывать нечего. */
export function relinkWarning({ old, oldStays, chatsFailed, linksFailed }: {
  old: string | null;
  oldStays: OldStays;
  chatsFailed: boolean;
  linksFailed: boolean;
}): string | null {
  const parts: string[] = [];
  if (oldStays === "shared")
    parts.push(`Прежний аккаунт (ID ${old}) остался в рабочих чатах: этот ID записан и у другого сотрудника.`);
  if (oldStays === "not_numeric")
    parts.push(`Прежний аккаунт (${old}) остался в рабочих чатах: он записан не числовым ID, бот не смог его найти.`);
  if (chatsFailed) parts.push(`Прежний аккаунт (ID ${old}) убран не из всех рабочих чатов.`);
  if (linksFailed) parts.push("Старые ссылки в рабочие чаты не отменены, или отменены не все: возможно, по ним ещё можно войти.");
  return parts.length ? `${parts.join(" ")} Сообщите об этом управляющему` : null;
}

/**
 * Форма прислала свой Telegram ID там, где его подключают кнопкой: значение не
 * записано. Текст для человека или null, если менять он ничего не просил.
 */
export function telegramFieldNote(typed: string | null, stored: string | null): string | null {
  return (typed?.trim() || null) === (stored?.trim() || null)
    ? null
    : "Telegram ID не изменён: свой Telegram подключают кнопкой «Подключить Telegram» в профиле. Остальное сохранено";
}
