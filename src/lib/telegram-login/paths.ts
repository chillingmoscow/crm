/**
 * Страницы с кнопкой «Подключить Telegram». Библиотека Telegram сама шлёт
 * `redirect_uri` = адрес текущей страницы (без строки запроса) и заменить его не
 * даёт, поэтому каждый путь владелец регистрирует в @BotFather. Кнопка на новой
 * странице — новая строка здесь (список показывают настройки Telegram).
 */
export const TELEGRAM_LOGIN_PATHS = ["/profile", "/onboarding", "/onboarding/employee", "/connect-telegram"] as const;
