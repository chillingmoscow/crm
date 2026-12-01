import { isDeploymentSkewError } from "../deployment-skew.ts";

/**
 * Почему не прошло серверное действие — с точки зрения выкатки:
 *
 * - `stale` — страница от прошлой сборки: сервер не знает её действие
 *   («Server Action … was not found», `UnrecognizedActionError`) или не
 *   грузится файл сборки. Действие точно не выполнялось.
 * - `network` — ответа нет или он оборван: нет сети, контейнер
 *   перезапускается, прокси отдал 502 («An unexpected response…»), поток
 *   ответа закрылся («Connection closed.»). Действие могло и выполниться —
 *   повтор идёт с тем же ключом запроса.
 * - `null` — обычная ошибка (база отказала, проверка не прошла).
 */
export type ActionFailure = "stale" | "network";

const NETWORK_SIGNATURES = [
  "failed to fetch", // Chrome
  "load failed", // Safari
  "networkerror when attempting to fetch", // Firefox
  "network request failed",
  "fetch failed",
  "the network connection was lost",
  "the internet connection appears to be offline",
  "an unexpected response was received from the server", // Next: ответ не RSC (502/503 прокси)
  "connection closed", // React Flight: поток ответа оборван
];

function text(error: unknown): string {
  if (error instanceof Error) return `${error.name} ${error.message}`.toLowerCase();
  if (typeof error === "string") return error.toLowerCase();
  if (error && typeof error === "object") {
    const e = error as { name?: unknown; message?: unknown };
    return `${typeof e.name === "string" ? e.name : ""} ${typeof e.message === "string" ? e.message : ""}`.toLowerCase();
  }
  return "";
}

export function classifyActionFailure(error: unknown): ActionFailure | null {
  if (isDeploymentSkewError(error)) return "stale";
  const hay = text(error);
  if (!hay.trim()) return null;
  return NETWORK_SIGNATURES.some((sig) => hay.includes(sig)) ? "network" : null;
}

/** Текст для формы, пока страница перезагружается на новую версию. */
export const RELOADING_TEXT = "Приложение обновилось — открываем новую версию";
/** Плашка в форме, восстановленной после обновления. */
export const RESTORED_TEXT = "Приложение обновилось — проверьте и сохраните ещё раз";
/**
 * Страница от прошлой сборки, а перезагрузить её сейчас нельзя (на странице
 * несохранённое): человек обновляет сам кнопкой в плашке, введённое вернётся.
 */
export const STALE_BLOCKED_TEXT = "Вышла новая версия приложения — нажмите «Обновить» в уведомлении, введённое сохранится";
