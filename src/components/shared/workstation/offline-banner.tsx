"use client";

import type { ReactNode } from "react";
import { WifiOff } from "lucide-react";

import { offlineBannerText } from "@/lib/workstation/offline";
import { cn } from "@/lib/utils";

/**
 * Плашка станции без связи: «Нет интернета — данные на 14:05». Встроенное
 * предупреждение дизайн-системы (amber), значок 16px тона. Под ней можно
 * дописать пояснение (`children`): например, что открытый день не сохранён.
 */
export function OfflineBanner({
  at,
  timeZone,
  className,
  children,
}: {
  /** Когда получены данные на экране (часы браузера, мс); null — неизвестно. */
  at: number | null;
  /** Пояс заведения: время в плашке — по его часам. */
  timeZone?: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div
      role="status"
      className={cn("flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm", className)}
    >
      <WifiOff size={16} className="mt-0.5 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden />
      <span>
        <span className="font-medium">{offlineBannerText(at, Date.now(), timeZone)}</span>
        . Менять ничего нельзя — связь вернётся, и всё обновится само.
        {children ? <> {children}</> : null}
      </span>
    </div>
  );
}
