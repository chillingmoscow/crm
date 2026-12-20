"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeftRight, ChevronLeft } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { errorText } from "@/lib/actions/error-text";
import type { HallDayReservation } from "@/lib/hall/map";
import { reservationBadge } from "@/lib/hall/reservations";
import { swapCandidates, swapLabel } from "@/lib/hall/swap";
import { formatClock } from "@/lib/hall/time";
import { RowShell } from "./booking-step-tables";
import { swapReservations } from "./hall-actions";
import { useHall } from "./hall-context";
import { tablesOf, type PanelParts } from "./reservation-edit";
import { firstName, guestCount, NO_GUEST } from "./table-card";
import { useRequestKeys } from "./use-reservation-actions";

/**
 * «Поменять столами»: резерв меняется столами с другим резервом того же дня (`crm_reservation_swap`,
 * миграция 524) — одним нажатием, без двух пересадок через свободный стол. Сидящих база пересаживает
 * с «сейчас», ждущих — переносит. Ревизия этого резерва запоминается при открытии (изменили с
 * другого устройства — выбор сбрасывается с подсказкой), второго — берётся живая на момент нажатия.
 */
export function useReservationSwap({ r, active, gone, onBack, onSwapped, onClosed }: {
  r: HallDayReservation;
  active: boolean;
  gone: boolean;
  onBack: () => void;
  onSwapped: () => void;
  onClosed: () => void;
}) {
  const hall = useHall();
  const { day, nowMin, isToday, isPast } = hall;
  const { requestFor } = useRequestKeys();
  const [base, setBase] = useState<number | null>(null);
  const [otherId, setOtherId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const begin = useCallback(() => {
    setBase(r.revision);
    setOtherId(null);
    setNotice(null);
    setError(null);
  }, [r.revision]);

  // Этот резерв изменили, пока шаг открыт (своя команда не в счёт).
  useEffect(() => {
    if (!active || pending || base === null) return;
    if (gone || (r.state !== "booked" && r.state !== "seated")) {
      toast.info(gone ? "Резерв перенесли на другой день или удалили" : "Резерв уже закрыли");
      setBase(null);
      onClosed();
      return;
    }
    if (r.revision === base) return;
    setNotice("Резерв изменили с другого устройства. Проверьте выбор.");
    setBase(r.revision);
  }, [active, pending, base, gone, r, onClosed]);

  const candidates = useMemo(() => swapCandidates(r, day.reservations), [r, day.reservations]);
  const other = candidates.find((x) => x.id === otherId) ?? null;
  // Выбранный резерв пропал из подходящих (закрыли, пересадили за этот стол).
  useEffect(() => {
    if (otherId && !other) setOtherId(null);
  }, [otherId, other]);

  const mine = tablesOf(day, r.tableIds);
  const theirs = other ? tablesOf(day, other.tableIds) : [];

  const submit = async () => {
    if (pending || !other || base === null) return;
    const key = `swap:${r.id}:${base}:${other.id}:${other.revision}`;
    setPending(true);
    setError(null);
    try {
      await hall.apply(await swapReservations({ id: r.id, revision: base }, { id: other.id, revision: other.revision }, requestFor(key)));
      for (const t of [...mine, ...theirs].slice(0, 2)) hall.flashTable(t.id);
      const codes = (ts: typeof mine) => ts.map((t) => t.code).join(", ");
      toast.success(`Столы поменяли: ${firstName(r.guest)} — ${codes(theirs)}, ${firstName(other.guest)} — ${codes(mine)}`);
      onSwapped();
    } catch (e) {
      setError(errorText(e, "Не удалось поменять столы. Проверьте соединение и повторите"));
    } finally {
      setPending(false);
    }
  };

  const parts: PanelParts = {
    title: "Поменять столами",
    description: [r.guest?.name ?? NO_GUEST, mine.length ? `сейчас ${mine.length > 1 ? "столы" : "стол"} ${mine.map((t) => t.code).join(", ")}` : null]
      .filter(Boolean).join(" · "),
    body: (
      <div className="motion-step-in flex flex-col gap-3">
        {notice && (
          <p role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-[13px]">{notice}</p>
        )}
        <p className="text-sm text-muted-foreground">С кем поменяться: гости этого резерва займут его столы, а те — ваши.</p>
        {candidates.length === 0 && <p className="text-sm text-muted-foreground">В этот день других резервов со своими столами нет.</p>}
        <div className="flex flex-col gap-2">
          {candidates.map((x) => {
            const badge = reservationBadge(x, day.reservations, nowMin, isToday, isPast);
            const codes = tablesOf(day, x.tableIds).map((t) => t.code).join(", ");
            return (
              <RowShell
                key={x.id}
                on={x.id === otherId}
                onClick={() => setOtherId((id) => (id === x.id ? null : x.id))}
                code={codes}
                title={<span className="break-words">{x.guest?.name ?? NO_GUEST}</span>}
                sub={`${formatClock(x.startMin)}–${formatClock(x.startMin + x.durationMin)} · ${guestCount(x.partySize)}`}
                aside={<StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>}
              />
            );
          })}
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
    ),
    footer: (
      <>
        <Button variant="ghost" className="mr-auto" disabled={pending} onClick={onBack}><ChevronLeft />Назад</Button>
        <Button disabled={!other} status={pending ? "pending" : undefined} onClick={() => void submit()}>
          <ArrowLeftRight />
          {other ? swapLabel(mine.map((t) => t.code), theirs.map((t) => t.code)) : "Поменять"}
        </Button>
      </>
    ),
    dirty: false,
  };
  return { begin, parts };
}
