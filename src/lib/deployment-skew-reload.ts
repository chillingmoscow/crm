import { isDeploymentSkewError } from "./deployment-skew";
import { handleStaleBuild } from "./deploy/client";

/**
 * Если ошибка — рассинхрон деплоя (устаревший клиентский бандл ↔ новый
 * сервер) и мы не перезагружались в пределах окна — ставит guard-флаг
 * и перезагружает страницу (клиент подтянет свежий бандл). Возвращает
 * `true`, если reload инициирован. No-op вне браузера и на не-skew
 * ошибках. Guard в sessionStorage (15 с) защищает от циклов, если ошибка
 * повторилась сразу после reload.
 *
 * Используется и в error-boundary (render-ошибки), и в глобальном
 * listener'е `unhandledrejection`/`error` (async-хендлеры, которые
 * boundary не ловит).
 */
export function maybeReloadForDeploymentSkew(error: unknown): boolean {
  if (typeof window === "undefined") return false;
  if (!isDeploymentSkewError(error)) return false;
  // Общий путь со сбоями действий: черновики открытых форм, защита от петли
  // (тот же ключ в sessionStorage), не перезагружаем при несохранённом на
  // странице — тогда плашка «Вышла новая версия» (src/lib/deploy/client.ts).
  return handleStaleBuild();
}
