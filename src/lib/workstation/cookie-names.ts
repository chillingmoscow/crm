/**
 * Имена cookie рабочей станции. Отдельно от `key.ts`: тот тянет `node:crypto`,
 * а имя ключа нужно и middleware (edge).
 */
export const WS_KEY_COOKIE = "ws_key";
