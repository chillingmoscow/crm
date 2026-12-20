"use client";

import { CircleHelp } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { GuestStatusBadge } from "@/components/crm/guest-status-badge";
import {
  GUEST_STATUS_CODES,
  defaultGuestStatusRules,
  guestStatusExplanation,
  type GuestStatus,
  type GuestStatusRules,
} from "@/lib/guests/status";
import { cn } from "@/lib/utils";

/**
 * «?» у статуса гостя: что значит каждый статус и по какому правилу он выставляется — при
 * порогах заведения (rules), а пока они не пришли, при порогах по умолчанию. Текущий статус
 * гостя выделен первым в списке.
 */
export function GuestStatusHelp({ status, rules }: { status: GuestStatus; rules: GuestStatusRules | null }) {
  const r = rules ?? defaultGuestStatusRules;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Что значит статус гостя"
          data-tip="Что значит статус"
          className="inline-flex size-5 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <CircleHelp className="size-4" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[22rem] max-w-[calc(100vw-2rem)] space-y-3 text-[13px]">
        <div className="space-y-1">
          <p className="text-sm font-semibold">Статусы гостей</p>
          <p className="text-muted-foreground">
            Статус показывает, как гость ходит к нам. Считается по визитам в этом заведении: резервы, на которые он
            пришёл, и чеки Quick Resto; несколько в один рабочий день — один визит. «Остывает» и «Пропал» — личные:
            от обычного перерыва между визитами самого гостя.
          </p>
        </div>
        <ul className="space-y-2.5">
          {[status, ...GUEST_STATUS_CODES.filter((c) => c !== status)].map((code, i) => (
            <li key={code} className={cn("space-y-1", i === 0 && "rounded-lg bg-muted/50 p-2")}>
              <div className="flex items-center gap-2">
                <GuestStatusBadge status={code} tip="" />
                {i === 0 && <span className="text-xs text-muted-foreground">у этого гостя</span>}
              </div>
              <p className="text-muted-foreground">{guestStatusExplanation(code, r)}</p>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">Пороги — для всего заведения, их меняет владелец в настройках гостей.</p>
      </PopoverContent>
    </Popover>
  );
}
