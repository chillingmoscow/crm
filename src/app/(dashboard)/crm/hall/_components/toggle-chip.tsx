"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Кнопка-переключатель пожелания (PlayStation, VIP): «Подобрать стол» и шаг «Когда» новой брони. */
export function ToggleChip({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "transition-colors duration-200",
        pressed ? "border-brand bg-brand/10 text-brand hover:bg-brand/15 hover:text-brand" : "text-muted-foreground",
      )}
    >
      {children}
    </Button>
  );
}
