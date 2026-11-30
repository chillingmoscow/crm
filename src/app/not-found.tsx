import type { Metadata } from "next";

import { NotFoundView } from "@/components/shared/not-found-view";

export const metadata: Metadata = { title: "Страница не найдена" };

/**
 * 404 вне приложения (без меню). Адреса внутри приложения ловит
 * `(dashboard)/[...missing]` и показывает ту же страницу в оболочке.
 */
export default function NotFound() {
  return <NotFoundView />;
}
