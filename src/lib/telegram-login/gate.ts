/** Заслон «Подключите Telegram» — правило без базы, под `node --test`. */

export type TelegramOrg = {
  requireTelegram: boolean;
  loginClientId: string | null;
  hasBot: boolean;
};

/** Кнопка входа в организации работает: есть и бот, и его Client ID. */
export function telegramConfigured(org: TelegramOrg): boolean {
  return org.hasBot && !!org.loginClientId?.trim();
}

/**
 * Показать вместо приложения экран подключения. `orgs` — организации, где у
 * человека действующая роль. Требование без настроенного входа не действует:
 * подключиться было бы нечем.
 */
export function needsTelegram({ telegramId, orgs, station, impersonating }: {
  telegramId: string | null;
  orgs: TelegramOrg[];
  station: boolean;
  impersonating: boolean;
}): boolean {
  if (telegramId?.trim() || station || impersonating) return false;
  return orgs.some((org) => org.requireTelegram && telegramConfigured(org));
}
