import type { ReactNode } from "react";

/** Строки вкладки «Предпочтения»: подпись слева (на телефоне — сверху), значение справа. */
export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-2 sm:grid-cols-[180px_minmax(0,1fr)] sm:items-baseline">
      <span className="text-sm text-muted-foreground">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function Chips({ items }: { items: string[] }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {/* Значения могут повторяться (два избранных микса без названия) — ключ по месту. */}
      {items.map((x, i) => (
        <span key={i} className="inline-flex min-h-7 items-center rounded-md bg-muted px-2.5 py-1 text-[13px] leading-tight">
          {x}
        </span>
      ))}
    </div>
  );
}
