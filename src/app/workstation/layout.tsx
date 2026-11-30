import type { Metadata } from "next";

export const metadata: Metadata = { title: "Рабочая станция" };

/**
 * Каркас экрана станции: весь экран, без меню приложения. Подпись слева
 * вверху и содержимое по центру рисуют сами экраны (`StationTop`, `StationScreen`).
 */
export default function WorkstationLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="relative min-h-dvh overflow-hidden bg-background text-foreground">{children}</main>
  );
}
