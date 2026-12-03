"use client";

import { History } from "lucide-react";
import { doneToggleLabel } from "@/lib/hall/reservations";
import { cn } from "@/lib/utils";

/**
 * «Завершены и отмены (N)» в строке вкладок, только на «Списке»: показывать ли завершённые,
 * отменённые и неявки. Включённый — синий на светлой подложке (шеврона, как у «Обзора» рядом,
 * у него нет). Нечего показывать и не
 * включён — кнопки нет.
 */
export function DoneToggle({ count, pressed, onChange }: { count: number; pressed: boolean; onChange: (next: boolean) => void }) {
  if (count === 0 && !pressed) return null;
  return (
    <button
      type="button"
      aria-pressed={pressed}
      data-tip={pressed ? "Скрыть завершённые и отменённые" : "Показать завершённые и отменённые"}
      onClick={() => onChange(!pressed)}
      className={cn(
        "touch-target mb-1.5 inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-[13px] font-medium outline-none transition-colors duration-300 focus-visible:ring-2 focus-visible:ring-ring",
        pressed ? "bg-brand/10 text-brand" : "text-muted-foreground hover:text-foreground",
      )}
    >
      <History className="size-4" aria-hidden />
      {doneToggleLabel(count)}
    </button>
  );
}
