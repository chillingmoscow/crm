import type { Metadata } from "next";

import { NotFoundView } from "@/components/shared/not-found-view";

export const metadata: Metadata = { title: "Страница не найдена" };

/** 404 внутри приложения: меню и шапка остаются, поиск ⌘K доступен. */
export default function DashboardNotFound() {
  return <NotFoundView inShell />;
}
