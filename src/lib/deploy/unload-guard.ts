/**
 * Защищена ли страница от ухода прямо сейчас: есть ли обработчик
 * `beforeunload`, который отменит уход (несохранённое — `useLeaveGuard`,
 * полоса «Сохранить», редакторы базы знаний и актов).
 *
 * Обработчики в приложении — чистые проверки (`preventDefault`, когда есть
 * несохранённое), поэтому их можно спросить пробным событием: перезагрузка
 * «на новую версию» при защищённой странице вызвала бы вопрос браузера
 * «Покинуть сайт?» — её не начинаем (src/lib/deploy/client.ts).
 */
export function unloadGuardActive(target: EventTarget | undefined = typeof window === "undefined" ? undefined : window): boolean {
  if (!target) return false;
  try {
    const probe = new Event("beforeunload", { cancelable: true });
    target.dispatchEvent(probe);
    return probe.defaultPrevented;
  } catch {
    return false;
  }
}
