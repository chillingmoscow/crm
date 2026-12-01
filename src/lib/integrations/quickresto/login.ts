/**
 * Логин API Quick Resto — это имя слоя в адресе `https://<login>.quickresto.ru`. Его
 * подставляют в адрес запроса, поэтому до записи и перед каждым запросом он проверяется:
 * буквы, цифры и дефис, не с дефиса, до 63 символов (метка DNS). Чистый модуль.
 */
export const QUICK_RESTO_LOGIN_RE = /^[a-z0-9][-a-z0-9]{0,62}$/i;

export const QUICK_RESTO_LOGIN_ERROR = "Логин Quick Resto: только латинские буквы, цифры и дефис";

export function isQuickRestoLogin(login: string): boolean {
  return QUICK_RESTO_LOGIN_RE.test(login);
}
