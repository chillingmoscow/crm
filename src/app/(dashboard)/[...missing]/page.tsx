import type { Metadata } from "next";
import { notFound } from "next/navigation";

// Без своего title Next после загрузки подставляет заголовок по умолчанию
// («Sheerly») поверх заголовка not-found.
export const metadata: Metadata = { title: "Страница не найдена" };

/**
 * Любой неизвестный адрес уводим в `(dashboard)/not-found.tsx`, чтобы 404
 * показывалась внутри оболочки (с меню), а не голым экраном корня.
 * Конкретные маршруты (вход, онбординг, api) имеют приоритет над catch-all.
 */
export default function MissingPage() {
  notFound();
}
