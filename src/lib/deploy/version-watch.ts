/**
 * Правила сверки версии сборки (`/api/version`) — чистые функции для тестов.
 * Сам наблюдатель — `src/lib/deploy/client.ts`.
 */

/** Сверять версию раз в минуту, пока вкладка на экране. */
export const VERSION_CHECK_MS = 60_000;
/** Как часто наблюдатель просыпается: проверить срок и отложенное обновление. */
export const VERSION_TICK_MS = 10_000;
/** Обновляться сама страница может, только если человек ничего не делал столько времени. */
export const AUTO_RELOAD_IDLE_MS = 30_000;

/** Пора ли спросить сервер о версии. */
export function versionCheckDue(s: { visible: boolean; inFlight: boolean; lastCheckAt: number; now: number }): boolean {
  return s.visible && !s.inFlight && s.now - s.lastCheckAt >= VERSION_CHECK_MS;
}

/** Ответ сервера о сборке против сборки страницы. Нет ответа или нет версии — `unknown`. */
export function compareBuild(current: string | null, server: string | null): "same" | "new" | "unknown" {
  if (!current || !server) return "unknown";
  return current === server ? "same" : "new";
}

/**
 * Можно ли обновить страницу самой, без вопроса: нет открытых форм (наши формы
 * с черновиком, любые окна и меню), фокус не в поле ввода, человек не трогал
 * страницу полминуты. Иначе — ждём, пока всё закроют.
 */
export function canAutoReload(s: {
  openForms: number;
  dialogOpen: boolean;
  editing: boolean;
  lastInputAt: number;
  now: number;
}): boolean {
  return s.openForms === 0 && !s.dialogOpen && !s.editing && s.now - s.lastInputAt >= AUTO_RELOAD_IDLE_MS;
}

/** Сколько помнить неудачную попытку обновиться на сборку (защита от петли). */
export const RELOAD_TRIED_TTL_MS = 5 * 60_000;

/**
 * Защита от петли: страница уже перезагружалась ради сборки `server` меньше 5
 * минут назад, а пришла опять старая `current` (кэш, прокси) — сама больше не
 * перезагружается, пока не пройдёт 5 минут. Отметка с временем: sessionStorage
 * копируется в вкладку, открытую из этой, — там она не должна держать старую
 * страницу вечно.
 */
export function reloadAlreadyTried(
  tried: { from: string; to: string; at?: number } | null,
  current: string | null,
  server: string | null,
  now: number,
): boolean {
  return !!tried && tried.from === current && tried.to === server && now - (tried.at ?? 0) < RELOAD_TRIED_TTL_MS;
}
