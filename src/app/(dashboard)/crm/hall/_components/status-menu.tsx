"use client";

import { useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { StatusBadge } from "@/components/ui/status-badge";
import type { StatusChoice } from "@/lib/hall/status-choices";
import type { StatusTone } from "@/lib/hall/types";

/**
 * Статус в шапке карточки резерва — выпадашка (как меню этапа кандидата, `CandidateStatusCell`):
 * бейдж со стрелкой, в списке текущий статус с галочкой и куда из него можно перейти
 * (`statusChoices`). Пунктов нет — просто бейдж.
 */
export function ReservationStatusMenu({ badge, choices, busy, onPick }: {
  badge: { label: string; tone: StatusTone };
  choices: StatusChoice[];
  busy: boolean;
  onPick: (choice: StatusChoice) => void;
}) {
  const [open, setOpen] = useState(false);
  if (choices.length === 0) return <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Изменить статус резерва: ${badge.label}`}
          disabled={busy}
          aria-busy={busy}
          className="inline-flex min-w-0 items-center gap-1 rounded-full text-left outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:cursor-default"
        >
          <StatusBadge tone={badge.tone} className="min-w-0">{badge.label}</StatusBadge>
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-48 p-1">
        <div className="space-y-0.5" aria-label="Статус резерва">
          {choices.map((c) => (
            <button
              key={c.state}
              type="button"
              disabled={c.step === null}
              className="flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent disabled:cursor-default disabled:hover:bg-transparent"
              onClick={() => {
                setOpen(false);
                onPick(c);
              }}
            >
              {c.label}
              {c.step === null && <Check className="size-3.5 text-muted-foreground" />}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
