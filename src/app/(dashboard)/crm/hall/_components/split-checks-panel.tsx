"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { toast } from "sonner";
import { PartySizeInput } from "@/components/crm/party-size-input";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { OptionSelect } from "@/components/ui/option-select";
import { errorText } from "@/lib/actions/error-text";
import { takeRestoredDraft, useDeployDraft, peekRestoredDraft } from "@/lib/deploy/client";
import { RESTORED_TEXT } from "@/lib/deploy/failure";
import { checksText, splitDurationMin, splittableOrders } from "@/lib/hall/cash-seating";
import { checksCount } from "@/lib/hall/open-orders";
import { MAX_PARTY_SINGLE } from "@/lib/hall/event";
import type { GuestHit } from "@/lib/hall/map";
import { formatClock } from "@/lib/hall/time";
import { randomUuid } from "@/lib/hall/uuid";
import { cashSeat } from "./hall-actions";
import { useHall } from "./hall-context";
import { GuestSearch } from "./seat-popover";
import { guestCount } from "./table-card";

/** Имя черновика панели «Это другие гости» (безопасная выкатка). */
export const SPLIT_DRAFT_FORM = "hall.split";
export type SplitDraft = {
  reservationId: string;
  tableId: string;
  /** Отмеченные чеки (открытия); null — как предложено. */
  chosen: string[] | null;
  /** null — как на кассе. */
  party: number | null;
  guest: GuestHit | null;
  durationMin: number | null;
  request: string;
};

/**
 * «Это другие гости» (дизайн 2026-12-07): часть чеков стола отделяется от сидящей компании в
 * новую посадку (`crm_hall_cash_seat`). Заранее отмечены только ничьи чеки.
 */
export function SplitChecksPanel({ open, reservationId, tableId, onClose }: {
  open: boolean;
  reservationId: string;
  tableId: string;
  onClose: () => void;
}) {
  const hall = useHall();
  const { day, nowMin } = hall;
  const table = day.tables.find((t) => t.id === tableId);
  const [restored] = useState(() => {
    const d = peekRestoredDraft<SplitDraft>(SPLIT_DRAFT_FORM);
    return d && d.reservationId === reservationId && d.tableId === tableId ? d : null;
  });
  useEffect(() => {
    if (restored) takeRestoredDraft(SPLIT_DRAFT_FORM);
  }, [restored]);
  const [chosenEdit, setChosen] = useState<string[] | null>(restored?.chosen ?? null);
  const [partyEdit, setParty] = useState<number | null>(restored?.party ?? null);
  const [guest, setGuest] = useState<GuestHit | null>(restored?.guest ?? null);
  const [durationEdit, setDuration] = useState<number | null>(restored?.durationMin ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Один ключ на открытую панель: повтор после сбоя не посадит гостей дважды.
  const [request] = useState(() => restored?.request ?? randomUuid());
  useDeployDraft(SPLIT_DRAFT_FORM, open, {
    reservationId, tableId, chosen: chosenEdit, party: partyEdit, guest, durationMin: durationEdit, request,
  } satisfies SplitDraft);

  const r = day.reservations.find((x) => x.id === reservationId);
  const orders = r ? splittableOrders(day.openOrders, r, tableId, day.dayStartHour * 60) : [];
  // Чеки закрыли или перенесли на кассе — отделять нечего.
  const gone = orders.length === 0;
  useEffect(() => {
    if (!open || !gone || busy) return;
    toast.info("Чеки на кассе изменились — отделять нечего");
    onClose();
  }, [open, gone, busy, onClose]);

  const keys = chosenEdit ?? orders.filter((o) => !o.reservationId).map((o) => o.openedAt);
  const chosen = orders.filter((o) => keys.includes(o.openedAt));
  const openedMin = chosen[0]?.openedMin ?? orders[0]?.openedMin ?? nowMin;
  const cashGuests = chosen.reduce((sum, o) => sum + o.guests, 0);
  const party = partyEdit ?? Math.min(cashGuests, MAX_PARTY_SINGLE);
  const nextStart = hall.occupancy
    .filter((x) => x.state === "booked" && x.tableIds.includes(tableId) && x.startMin > openedMin)
    .reduce<number | null>((min, x) => (min === null || x.startMin < min ? x.startMin : min), null);
  const durationMin = durationEdit ?? splitDurationMin(openedMin, nextStart, nowMin);
  // «До скольки»: получасовые отметки и значение по умолчанию.
  const ends = new Set<number>([openedMin + durationMin]);
  for (let end = Math.ceil((openedMin + 30) / 30) * 30; end <= openedMin + 900; end += 30) ends.add(end);
  const untilOptions = [...ends].sort((a, b) => a - b).map((end) => ({ value: String(end - openedMin), label: formatClock(end) }));
  // Прежним гостям должен остаться хотя бы один их чек.
  const own = orders.filter((o) => o.reservationId);
  const takesAll = own.length > 0 && own.every((o) => keys.includes(o.openedAt));

  const save = async () => {
    if (busy || !table) return;
    const problem = chosen.length === 0 ? "Отметьте чеки других гостей"
      : takesAll ? "Оставьте прежним гостям хотя бы один чек"
        : party < 1 ? "Укажите число гостей" : null;
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const saved = await hall.apply(await cashSeat(request, {
        tableId, openedAt: chosen.map((o) => o.openedAt), partySize: party, durationMin, guest: guest ? { id: guest.id } : null,
      }));
      if (saved.repeated) toast.info("Посадка уже была записана раньше — проверьте гостя, число гостей и время");
      else toast.success(`За столом ${table.code} ещё одна компания`);
      hall.flashTable(tableId);
      onClose();
    } catch (e) {
      setError(errorText(e, "Не удалось отделить чеки"));
      setBusy(false);
    }
  };

  return (
    <EditDrawer
      open={open}
      onOpenChange={(next) => { if (!next && !busy) onClose(); }}
      title="Это другие гости"
      description={table ? `Стол ${table.code}` : undefined}
      footer={(
        <Button disabled={busy} status={busy ? "pending" : undefined} onClick={() => void save()}>
          Отделить
        </Button>
      )}
    >
      {restored && <p role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm">{RESTORED_TEXT}</p>}
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-[13px] font-medium">Чеки других гостей</legend>
        {orders.map((o) => (
          <label key={o.openedAt} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2 text-sm tabular-nums">
            <Checkbox
              checked={keys.includes(o.openedAt)}
              onCheckedChange={(on) => setChosen(on === true ? [...keys, o.openedAt] : keys.filter((x) => x !== o.openedAt))}
            />
            <span>с {formatClock(o.openedMin)}</span>
            <span className="text-muted-foreground">{o.guests > 0 ? guestCount(o.guests) : "гостей не указано"}</span>
            {o.waiter && <span className="text-muted-foreground">{o.waiter}</span>}
            <span className="ml-auto">{checksText(checksCount([o]), o.total)}</span>
          </label>
        ))}
      </fieldset>
      <div>
        <div className="mb-2 flex justify-between text-[13px] font-medium">
          Гость <span className="font-normal text-muted-foreground">необязательно</span>
        </div>
        {guest ? (
          <div className="flex items-center gap-3 rounded-lg border px-3 py-2">
            <span className="min-w-0 flex-1 break-words text-sm font-semibold">{guest.name}</span>
            <Button variant="ghost" size="icon" className="size-8 [@media(pointer:coarse)]:size-10 shrink-0" aria-label="Выбрать другого гостя" onClick={() => setGuest(null)}>
              <X />
            </Button>
          </div>
        ) : <GuestSearch onPick={setGuest} />}
      </div>
      <div>
        <div className="mb-2 text-[13px] font-medium">Сколько гостей</div>
        <PartySizeInput value={party} max={MAX_PARTY_SINGLE} onChange={setParty} />
      </div>
      <div>
        <div className="mb-2 text-[13px] font-medium">До скольки</div>
        <OptionSelect aria-label="До скольки" value={String(durationMin)} onValueChange={(v) => setDuration(Number(v))} options={untilOptions} />
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </EditDrawer>
  );
}
