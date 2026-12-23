import Link from "next/link";
import { ArrowRight, Inbox } from "lucide-react";

import { countRu, pluralRu } from "@/lib/format/plural";
import { cn } from "@/lib/utils";

/** «3 платежа ждут разбора». */
export function inboxCountText(count: number): string {
  return `${countRu(count, "платёж", "платежа", "платежей")} ${pluralRu(
    count,
    "ждёт",
    "ждут",
    "ждут",
  )} разбора`;
}

/**
 * Спокойная строка на «Дашборде» финансов: сколько платежей ждут решения.
 * Вся строка — ссылка в «На разбор». Красным не выделяется: о срочном уже
 * говорят значок в меню и главная. При нуле не рисуется.
 */
export function InboxPlaque({ count, className }: { count: number; className?: string }) {
  if (count <= 0) return null;
  return (
    <Link
      href="/finance/inbox"
      className={cn(
        "flex min-w-0 items-center gap-3 rounded-lg border bg-card p-3 text-sm transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      <Inbox className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1">{inboxCountText(count)}</span>
      <span className="inline-flex shrink-0 items-center gap-1 font-medium">
        Разобрать
        <ArrowRight className="size-4" aria-hidden />
      </span>
    </Link>
  );
}
