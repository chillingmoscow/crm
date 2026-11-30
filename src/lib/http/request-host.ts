/**
 * Адрес для редиректа из middleware — тот, по которому пришёл браузер.
 *
 * Next строит `request.nextUrl` через `NextURL`, а он заменяет любой адрес
 * петли (`127.0.0.1`, `[::1]`) на `localhost`. Локальный стенд открывают на
 * 127.0.0.1 (у localhost cookie общие со всеми стендами), и редирект от
 * `nextUrl` уводил браузер на localhost — для cookie это другой сайт: там нет
 * ни входа, ни ключа рабочей станции, и станция после «Завершить работу»
 * попадала на форму входа по почте. Здесь возвращаем браузеру его адрес
 * петли из заголовка `Host`.
 *
 * Другие адреса не трогаем: на проде редирект от `nextUrl` совпадает с адресом
 * сервера, и Next отдаёт его относительным. Чтобы Next сам не заменил
 * возвращённый адрес обратно на localhost, в next.config включён
 * `skipMiddlewareUrlNormalize`.
 *
 * Чистый модуль без Next: его читает middleware (edge) и тесты.
 */

/** 127.0.0.0/8 и IPv6-петля — их NextURL переписывает в localhost. */
const LOOPBACK_RE = /^(?:127(?:\.\d{1,3}){3}|\[::1\])$/;

type MutableUrl = { hostname: string; port: string; pathname: string; search: string };

/** Хост и порт из заголовка `Host`; `null` — заголовка нет или он не похож на адрес. */
function parseHost(host: string | null): { hostname: string; port: string } | null {
  if (!host || !/^[A-Za-z0-9.\-[\]:]+$/.test(host)) return null;
  try {
    const url = new URL(`http://${host}`);
    return { hostname: url.hostname, port: url.port };
  } catch {
    return null;
  }
}

/**
 * Копия адреса `url` (это `request.nextUrl.clone()`) с путём `pathname` и без
 * строки запроса. Если браузер пришёл на адрес петли, а Next записал его как
 * localhost, — хост из `Host`, как у браузера.
 */
export function sameOriginRedirectUrl<T extends MutableUrl>(url: T, headers: Headers, pathname: string): T {
  const browser = parseHost(headers.get("host"));
  if (browser && url.hostname === "localhost" && LOOPBACK_RE.test(browser.hostname) && browser.port === url.port) {
    url.hostname = browser.hostname;
  }
  url.pathname = pathname;
  url.search = "";
  return url;
}
