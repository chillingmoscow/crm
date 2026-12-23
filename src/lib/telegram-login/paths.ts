/** Экран «Подключите Telegram», он же заслон. */
export const CONNECT_TELEGRAM_PATH = "/connect-telegram";
/** Тот же экран для пробного входа владельца. Строка запроса в `redirect_uri` не входит. */
export const TELEGRAM_TRIAL_HREF = `${CONNECT_TELEGRAM_PATH}?trial=1`;

/**
 * Страницы с кнопкой «Подключить Telegram». Библиотека Telegram сама шлёт
 * `redirect_uri` = адрес текущей страницы (без строки запроса) и заменить его не
 * даёт, поэтому каждый путь владелец регистрирует в @BotFather. Кнопка на новой
 * странице — новая строка здесь (список показывают настройки Telegram).
 */
export const TELEGRAM_LOGIN_PATHS = ["/profile", "/profile/chats", "/onboarding", "/onboarding/employee", CONNECT_TELEGRAM_PATH] as const;

export type LoginPage = { path: string; trial: boolean };

/**
 * С какой страницы пришёл вход. Верим заголовку Referer; `claimed` (адрес от
 * самой страницы) — только когда браузер прислал его без пути или не прислал.
 * Не страница с кнопкой — `null`.
 */
export function loginPage(referer: string | null, claimed: unknown): LoginPage | null {
  const parse = (value: string) => {
    try {
      return new URL(value, "http://local");
    } catch {
      return null;
    }
  };
  const sent = referer ? parse(referer) : null;
  const url = sent && sent.pathname !== "/" ? sent : typeof claimed === "string" ? parse(claimed) : null;
  if (!url || !(TELEGRAM_LOGIN_PATHS as readonly string[]).includes(url.pathname)) return null;
  return {
    path: url.pathname,
    trial: url.pathname === CONNECT_TELEGRAM_PATH && url.searchParams.get("trial") === "1",
  };
}
