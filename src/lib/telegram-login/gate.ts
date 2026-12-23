/** Правила входа через Telegram и заслона — без базы, под `node --test`. */

export type TelegramOrg = {
  accountId: string;
  /** Человек — владелец организации. */
  owned: boolean;
  requireTelegram: boolean;
  loginClientId: string | null;
  hasBot: boolean;
};

/** Кнопка входа в организации работает: есть и бот, и его Client ID. */
export function telegramConfigured(org: TelegramOrg): boolean {
  return org.hasBot && !!org.loginClientId?.trim();
}

/**
 * Чьим ботом входит человек. Экран с кнопкой и сервер, принимающий токен,
 * обязаны выбрать одинаково: токен выписан на Client ID этой организации.
 * Сначала — те, что требуют Telegram, среди равных — активная.
 * `trial` — пробный вход владельца: только активная организация.
 */
export function chooseTelegramLogin(
  orgs: TelegramOrg[],
  activeAccountId: string | null,
  trial = false,
): { accountId: string; clientId: string } | null {
  const rank = (org: TelegramOrg) => (org.requireTelegram ? 2 : 0) + (org.accountId === activeAccountId ? 1 : 0);
  const [best] = orgs
    .filter((org) => telegramConfigured(org) && (!trial || org.accountId === activeAccountId))
    .sort((a, b) => rank(b) - rank(a) || (a.accountId < b.accountId ? -1 : 1));
  return best ? { accountId: best.accountId, clientId: best.loginClientId!.trim() } : null;
}

/**
 * Показать вместо приложения экран подключения. Требование без настроенного
 * входа не действует: подключиться было бы нечем.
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
