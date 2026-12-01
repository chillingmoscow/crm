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
 * Можно ли обновить страницу самой, без вопроса. Только на рабочей станции
 * (обычному пользователю — плашка «Вышла новая версия», `newBuildReaction`),
 * и только когда нет открытых форм (наши формы с черновиком, любые окна и
 * меню), страница не защищена от ухода (несохранённое — `beforeunload`),
 * фокус не в поле ввода и человек не трогал страницу полминуты. Иначе — ждём.
 */
export function canAutoReload(s: {
  station: boolean;
  openForms: number;
  dialogOpen: boolean;
  editing: boolean;
  unloadGuard: boolean;
  lastInputAt: number;
  now: number;
}): boolean {
  return (
    s.station &&
    s.openForms === 0 &&
    !s.dialogOpen &&
    !s.editing &&
    !s.unloadGuard &&
    s.now - s.lastInputAt >= AUTO_RELOAD_IDLE_MS
  );
}

/**
 * Что делать, когда сервер уже на новой сборке, а страница — на старой:
 * станция обновляется сама (`auto`, когда `canAutoReload`), обычный
 * пользователь видит тихую плашку с кнопкой «Обновить» (`banner`) и решает сам.
 */
export function newBuildReaction(station: boolean): "auto" | "banner" {
  return station ? "auto" : "banner";
}

/**
 * Перезагрузка «на новую версию» без вопроса — только после явного сбоя
 * действия («страница прошлой сборки») и только если страница не защищена от
 * ухода: иначе браузер спросил бы «Покинуть сайт?». Нажатие «Обновить» в
 * плашке — решение человека, его пускаем всегда.
 */
export function mayReloadNow(reason: "stale" | "auto" | "user", unloadGuard: boolean): boolean {
  return reason === "user" || !unloadGuard;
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
