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
  // Значок вкладки: без него браузер просил /favicon.ico, получал 404 и рисовал пустой лист.
  // `icons` отменяет ссылку на apple-icon.tsx, поэтому она названа здесь же.
  icons: { icon: { url: "/icon.svg", type: "image/svg+xml" }, apple: "/apple-icon" },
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
// ThemeColorMeta (providers.tsx).
// `viewportFit: "cover"` — страница до краёв экрана (под вырезом и полосой
// «домой»), отступы от них — env(safe-area-inset-*): body и safe-edge-* в
// globals.css, плавающие полосы, боковое меню. docs/mobile-web.md §18.
export const viewport: Viewport = {
  viewportFit: "cover",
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
