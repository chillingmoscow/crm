import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";

import { Providers } from "@/components/shared/providers";
import { GlobalTooltip } from "@/components/ui/global-tooltip";
import { DeploymentSkewListener } from "@/components/shared/deployment-skew-listener";

import "./globals.css";

const inter = Inter({
  subsets: ["latin", "cyrillic"],
  variable: "--font-inter",
  display: "swap",
});

export const metadata: Metadata = {
  // Каждый маршрут задаёт свой title строкой («Сотрудники»), шаблон
  // добавляет «— Sheerly». Страница без своего title получает default.
  title: { template: "%s — Sheerly", default: "Sheerly" },
  description: "Корпоративная платформа управления заведениями",
  // iOS PWA: даёт standalone-режим и корректный заголовок на экране
  // «Домой». Без этого Web Push на iPhone не работает (нужна установка).
  appleWebApp: {
    capable: true,
    title: "Sheerly",
    statusBarStyle: "default",
  },
};

// Цвет строки состояния и панели браузера на телефоне — фон приложения
// (`--background`) в теме системы; выбранную в приложении тему досинхронизирует
// ThemeColorMeta (providers.tsx). `viewportFit` не включаем: тогда шапке и
// нижним панелям нужны отступы под вырез и полосу «домой».
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fafafa" },
    { media: "(prefers-color-scheme: dark)", color: "#09090b" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ru" suppressHydrationWarning className={inter.variable}>
      <body className="antialiased font-sans">
        <Providers>{children}</Providers>
        <GlobalTooltip />
        <DeploymentSkewListener />
      </body>
    </html>
  );
}
