/**
 * Разделы рабочей станции заведения (дизайн станции v2, §2; главная станции):
 * Главная, «Резервы», «Гости», «График» и «База знаний». «График» открыт только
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
];

/**
 * Заголовок запроса с путём страницы: middleware кладёт его, dashboard-layout
 * читает (layout сам путь не получает). Клиентский заголовок затирается.
 */
export const PATHNAME_HEADER = "x-app-pathname";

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
    STATION_PATHS.some((s) => (s.exact ? path === s.path || path === `${s.path}/` : underPrefix(path, s.path))) ||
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
