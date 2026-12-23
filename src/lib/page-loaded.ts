/**
 * Страница догрузилась целиком: сервер отдал последний кусок разметки.
 *
 * Запросы, которые общая оболочка (меню, колокольчик) шлёт сама при открытии
 * страницы, начинаются только после этого. Server action меняет состояние
 * роутера Next 15; если в ту же секунду кусок страницы придёт с `notFound()`
 * или `redirect()`, роутер падает с React #310, и вместо «Такой страницы нет»
 * человек видит белый экран «Application error».
 */
export function pageLoaded(): Promise<void> {
  if (typeof document === "undefined" || document.readyState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    // Следующим заданием: сначала React разберёт сам последний кусок.
    window.addEventListener("load", () => setTimeout(resolve, 0), { once: true });
  });
}
