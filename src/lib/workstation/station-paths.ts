/**
 * Разделы рабочей станции заведения (дизайн станции v2, §2; главная станции):
 * Главная, «Резервы», «Гости», «График», «База знаний», «Акты списаний»,
 * «Акты приготовлений» и «Акты переработки» (свои акты и форма: права на журнал в наборе станции нет). «График» открыт только
 * самим разделом (`exact`): страницы планирования (`/schedule/templates`,
 * `/schedule/attendance`) на станции закрыты, задачи идут как
 * `/schedule?view=tasks`. Меню, палитра ⌘K и переходы в сессии станции режутся
 * по этому списку; права режет база (`list_my_permissions` отдаёт в сессии
 * станции только её набор), а здесь — всё, что от прав не зависит (профиль,
 * уведомления, справка).
 *
 * Чистый модуль без React и Next: его читают и middleware (edge), и клиент.
 * Иконки и права меню — в `station-nav.ts`, сюда их не тянем.
 */

export const STATION_HOME = "/station";

export const STATION_PATHS: readonly { path: string; exact?: boolean }[] = [
  { path: STATION_HOME },
  { path: "/crm/hall" },
  { path: "/crm/guests" },
  { path: "/schedule", exact: true },
  { path: "/knowledge" },
  { path: "/documents/writeoffs" },
  { path: "/documents/cooking" },
  { path: "/documents/processing" },
  { path: "/documents/supplies" },
];

/**
 * Заголовок запроса с путём страницы: middleware кладёт его, dashboard-layout
 * читает (layout сам путь не получает). Клиентский заголовок затирается.
 */
export const PATHNAME_HEADER = "x-app-pathname";

/**
 * Страницы станции, которые открываются без интернета (только просмотр): их
 * ответ middleware помечает заголовком, и service worker (`public/sw.js`,
 * там тот же список) сохраняет последнюю копию.
 */
export const STATION_OFFLINE_PAGES: readonly string[] = [STATION_HOME, "/crm/hall"];
export const STATION_OFFLINE_HEADER = "x-station-offline";

/** Кроме разделов: экран самой станции и `/api` (картинки, прокси). */
const STATION_SERVICE_PATHS = ["/workstation", "/api"] as const;

function underPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * Можно ли открыть путь на станции. Строка запроса и якорь не учитываются;
 * раздел совпадает целиком или префиксом с `/` (`/crm/guestsX` — нет).
 */
export function isStationPath(pathname: string): boolean {
  const path = pathname.split(/[?#]/, 1)[0];
  if (!path.startsWith("/")) return false;
  return (
    STATION_PATHS.some((s) => (s.exact ? path === s.path : underPrefix(path, s.path))) ||
    STATION_SERVICE_PATHS.some((prefix) => underPrefix(path, prefix))
  );
}

/**
 * Уведомления на станции — только о гостях (`crm.guest.*`): остальные
 * личные (зарплата, график, задачи) у общего компьютера не показываем.
 */
export const STATION_NOTIFICATION_PREFIX = "crm.guest.";

/** Уведомление этого типа можно показать на станции. */
export function isStationNotification(type: string): boolean {
  return type.startsWith(STATION_NOTIFICATION_PREFIX);
}

/**
 * Активен ли пункт меню станции на этой странице. «График» и «Задачи» — одна
 * страница `/schedule` с разным видом: «Задачи» — при `view=tasks`, «График» —
 * при любом другом виде. Остальные пункты — по пути и его подпутям.
 */
export function isStationNavActive(href: string, pathname: string, view: string | null): boolean {
  const [path, query = ""] = href.split("?", 2);
  if (path === "/schedule") {
    const itemTasks = new URLSearchParams(query).get("view") === "tasks";
    return pathname === path && itemTasks === (view === "tasks");
  }
  return pathname === path || pathname.startsWith(`${path}/`);
}
