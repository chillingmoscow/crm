import type { Metadata } from "next";
import { SheerlyLogo } from "@/app/(auth)/_components/sheerly-logo";

export const metadata: Metadata = { title: "Рабочая станция" };

/** Каркас экрана станции: логотип и одна колонка по центру, без меню приложения. */
export default function WorkstationLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col bg-background px-6 py-6 text-foreground sm:px-12 sm:py-8">
      <SheerlyLogo className="h-8 w-auto self-start" />
      <div className="flex flex-1 items-center justify-center py-12">
        <div className="w-full max-w-[400px]">{children}</div>
      </div>
    </main>
  );
}
