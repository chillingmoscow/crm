/**
 * Разделы рабочей станции заведения (дизайн станции v2, §2): на общем
 * компьютере у стойки открыты только «Резервы» и «Гости». Меню, палитра ⌘K и
 * переходы в сессии станции режутся по этому списку; права режет база
 * (`list_my_permissions` отдаёт в сессии станции только её набор), а здесь —
 * всё, что от прав не зависит (Главная, профиль, уведомления, справка).
 *
 * Чистый модуль без React и Next: его читают и middleware (edge), и клиент.
 */

export const STATION_PATHS = ["/crm/hall", "/crm/guests"] as const;

/** Куда уводим со страницы, которой на станции нет. */
export const STATION_HOME = STATION_PATHS[0];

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
    STATION_PATHS.some((prefix) => underPrefix(path, prefix)) ||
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
