"use client";

import type { ReactNode } from "react";
import { Quote } from "lucide-react";
import { DrawerSection } from "@/components/ui/drawer-blocks";
import { pluralRu } from "@/lib/format/plural";
import { lastVisitText } from "@/lib/guests/last-visit";
import { friendLine, friendsInHall } from "@/lib/hall/friends";
import type { HallGuest } from "@/lib/hall/map";
import { PREF_LABEL } from "@/lib/hall/mini-card";
import type { HallTable } from "@/lib/hall/types";
import { cn } from "@/lib/utils";
import { useHall } from "./hall-context";

/**
 * Что известно о госте: «Что важно знать» и «Визиты». Одни и те же блоки и права в панели
 * резерва и после выбора гостя в новом резерве. `reservationId` — открытый резерв: только с
 * ним есть смысл показывать, кто из знакомых сейчас в зале.
 */
export function GuestFacts({ guest, reservationId }: { guest: HallGuest; reservationId?: string }) {
  return (
    <>
      <WhatToKnow guest={guest} reservationId={reservationId} />
      {(hasHistory(guest) || guest.lastVisit) && <HistoryStrip guest={guest} />}
    </>
  );
}

const hasHistory = (g: HallGuest) => g.stats.visits + g.stats.noshow + g.stats.cancel > 0;

function TagChip({ children }: { children: ReactNode }) {
  return <span className="inline-flex h-6 items-center rounded-md bg-muted px-2 text-[13px]">{children}</span>;
}

/** «Что важно знать»: заметка команды и анкета метками, любимые столы по порядку. */
function WhatToKnow({ guest, reservationId }: { guest: HallGuest; reservationId?: string }) {
  const { day, occupancy, isToday } = useHall();
  const tables = day.tables;
  const fav = guest.favTableIds.map((id) => tables.find((t) => t.id === id)).filter((t): t is HallTable => !!t);
  // Знакомые, которые сейчас за столами: к кому подсадить при полной посадке (только сегодня).
  // Привычки и знакомые — подробности гостя: без права на них сервер их и не отдаёт.
  const details = day.canSeeDetails;
  const friends = reservationId && isToday && details ? friendsInHall(guest.friendIds, reservationId, occupancy, tables) : [];
  const rows = [
    ...guest.prefs.map((p) => ({ key: p.kind, label: PREF_LABEL[p.kind], values: p.values })),
    ...(fav.length ? [{ key: "fav", label: "Любит сидеть", values: fav.map((t) => `${t.code} (${t.name})`) }] : []),
    ...(details && guest.usualTime ? [{ key: "usual", label: "Обычно бывает", values: [guest.usualTime.replace(/^обычно /, "")] }] : []),
    ...(friends.length
      ? [{
          key: "friends",
          label: "Знакомые в зале",
          values: friends.map(friendLine),
        }]
      : []),
  ];
  if (!guest.note && rows.length === 0) return null;
  return (
    <DrawerSection title="Что важно знать">
      {guest.note && (
        <blockquote className="flex items-start gap-2.5 rounded-lg border bg-muted/40 px-3 py-2.5 text-sm">
          <Quote className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 whitespace-pre-wrap break-words">{guest.note}</span>
        </blockquote>
      )}
      {rows.length > 0 && (
        <dl className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-2.5">
          {rows.map((row) => (
            <div key={row.key} className="contents">
              <dt className="pt-0.5 text-[13px] text-muted-foreground">{row.label}</dt>
              <dd className="flex min-w-0 flex-wrap gap-1.5">
                {row.values.map((v) => <TagChip key={v}>{v}</TagChip>)}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </DrawerSection>
  );
}

/**
 * Визиты гостя по резервам — одна полоса: визиты, опоздания (и среднее), неявки, отмены; ниже —
 * последний визит. «По резервам» — в заголовке: чеки прошлых лет сюда не входят, и рядом с
 * «седьмой визит» в сводке число иначе спорило бы.
 */
function HistoryStrip({ guest }: { guest: HallGuest }) {
  const { today } = useHall();
  const { visits, late, avgLate, noshow, cancel } = guest.stats;
  // Повод для разговора у стола: «О, давно не были». Визит раньше дня на экране.
  const last = guest.lastVisit ? lastVisitText(guest.lastVisit, today) : null;
  const cells = [
    { key: "visits", value: visits, label: pluralRu(visits, "визит", "визита", "визитов"), warn: false },
    {
      key: "late", value: late,
      label: pluralRu(late, "опоздание", "опоздания", "опозданий"),
      // Среднее — своей строкой: в четверти панели «опоздания, около 14 мин» не помещается.
      sub: avgLate ? `около ${Math.round(avgLate)} мин` : undefined,
      warn: guest.flags.oftenLate,
    },
    { key: "noshow", value: noshow, label: pluralRu(noshow, "неявка", "неявки", "неявок"), warn: noshow > 0 },
    { key: "cancel", value: cancel, label: pluralRu(cancel, "отмена", "отмены", "отмен"), warn: false },
  ];
  return (
    <DrawerSection title="Визиты по резервам">
      <dl className="grid grid-cols-4 divide-x rounded-lg border">
        {cells.map((c) => (
          <div key={c.key} className="flex min-w-0 flex-col gap-0.5 px-3 py-2.5">
            <dt className="sr-only">{c.label}</dt>
            <dd className={cn("text-xl font-semibold leading-tight tracking-tight tabular-nums", c.warn && "text-amber-700 dark:text-amber-400")}>
              {c.value}
            </dd>
            <dd aria-hidden className="text-xs leading-snug text-muted-foreground">{c.label}</dd>
            {"sub" in c && c.sub && <dd className="text-xs leading-snug tabular-nums text-muted-foreground">{c.sub}</dd>}
          </div>
        ))}
      </dl>
      {last && (
        <p className="text-[13px] text-muted-foreground">
          Последний визит: <span className="text-foreground">{last}</span>
        </p>
      )}
    </DrawerSection>
  );
}
