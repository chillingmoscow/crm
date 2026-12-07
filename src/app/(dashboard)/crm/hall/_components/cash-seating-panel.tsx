"use client";

import { useEffect, useRef, useState } from "react";
import { Armchair, X } from "lucide-react";
import { toast } from "sonner";
import { PartySizeInput } from "@/components/crm/party-size-input";
import { useConfirm } from "@/components/shared/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { OptionSelect } from "@/components/ui/option-select";
import { errorText } from "@/lib/actions/error-text";
import { takeRestoredDraft, useDeployDraft, peekRestoredDraft } from "@/lib/deploy/client";
import { RESTORED_TEXT } from "@/lib/deploy/failure";
import { cashDurationMin, cashTotalText, otherOrders } from "@/lib/hall/cash-seating";
import { MAX_PARTY_SINGLE } from "@/lib/hall/event";
import type { GuestHit } from "@/lib/hall/map";
import { cashierSeatQuestion } from "@/lib/hall/open-orders";
import { seatWarning, sharedAt } from "@/lib/hall/shared-seat";
import { formatClock } from "@/lib/hall/time";
import { randomUuid } from "@/lib/hall/uuid";
import { cashSeat, reservationCommand } from "./hall-actions";
import { UNDO_TOAST_MS, useReservationActions, useWideScreen } from "./use-reservation-actions";
import { useHall } from "./hall-context";
import { GuestSearch } from "./seat-popover";
import { guestCount, partyName } from "./table-card";

/** Имя черновика панели посадки по кассе (безопасная выкатка). */
export const CASH_DRAFT_FORM = "hall.cash";
export type CashDraft = {
  tableId: string;
  /** Снятые галочки чеков (открытия) — новые чеки по умолчанию входят в компанию. */
  skipped: string[] | null;
  /** null — как на кассе. */
  party: number | null;
  guest: GuestHit | null;
  /** null — по умолчанию (3 часа, не позже следующего резерва). */
  durationMin: number | null;
  request: string;
};

/**
 * Посадка по кассе, ещё не записанная (дизайн 2026-12-03, §2): гость, число гостей,
 * «до скольки», пересадка и закрытие. Первое сохранение — включая пересадку и закрытие —
 * сначала создаёт посадку (`crm_hall_cash_seat`), дальше это обычная посадка.
 */
export function CashSeatingPanel({ open, tableId, intent, onClose }: {
  open: boolean;
  tableId: string;
  intent?: "move" | "finish" | "add";
  onClose: () => void;
}) {
  const hall = useHall();
  const { day, nowMin } = hall;
  const { undo } = useReservationActions();
  const table = day.tables.find((t) => t.id === tableId);
  // На телефоне — только просмотр: действия и окно посадки есть на планшете и компьютере.
  const wide = useWideScreen();
  const canEdit = day.canManage && wide;
  const [restored] = useState(() => {
    const d = peekRestoredDraft<CashDraft>(CASH_DRAFT_FORM);
    return d && d.tableId === tableId ? d : null;
  });
  useEffect(() => {
    if (restored) takeRestoredDraft(CASH_DRAFT_FORM);
  }, [restored]);
  const [skippedEdit, setSkipped] = useState<string[] | null>(restored?.skipped ?? null);
  const [partyEdit, setParty] = useState<number | null>(restored?.party ?? null);
  const [guest, setGuest] = useState<GuestHit | null>(restored?.guest ?? null);
  const [durationEdit, setDuration] = useState<number | null>(restored?.durationMin ?? null);
  const [moveTo, setMoveTo] = useState("");
  const [moving, setMoving] = useState(intent === "move");
  const [busy, setBusy] = useState<"save" | "move" | "finish" | "add" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Один ключ на открытую панель: повтор после сбоя не посадит гостей дважды.
  const [request] = useState(() => restored?.request ?? randomUuid());
  const [moveKeys] = useState(() => ({ move: randomUuid(), finish: randomUuid() }));
  useDeployDraft(CASH_DRAFT_FORM, open && canEdit, {
    tableId, skipped: skippedEdit, party: partyEdit, guest, durationMin: durationEdit, request,
  } satisfies CashDraft);
  const { confirm, dialog } = useConfirm();

  const orders = day.openOrders
    .filter((o) => o.tableId === tableId && !o.reservationId && o.openedMin >= day.dayStartHour * 60)
    .sort((a, b) => a.openedMin - b.openedMin);
  // За столом уже сидят — заранее отмечены только чеки не их компании.
  const others = otherOrders(day.openOrders, day.reservations, tableId, day.dayStartHour * 60);
  const seatedHere = day.reservations.some((r) => r.state === "seated" && r.tableIds.includes(tableId));
  const skipped = skippedEdit ?? (seatedHere ? orders.filter((o) => !others.some((x) => x.openedAt === o.openedAt)).map((o) => o.openedAt) : []);
  const chosen = orders.filter((o) => !skipped.includes(o.openedAt));
  // Заказ закрыли на кассе (или посадку записали с другого устройства) — записывать нечего.
  const gone = orders.length === 0;
  useEffect(() => {
    if (!open || !gone || busy) return;
    toast.info("Заказ на кассе уже закрыт или записан");
    onClose();
  }, [open, gone, busy, onClose]);

  const openedMin = chosen[0]?.openedMin ?? orders[0]?.openedMin ?? nowMin;
  const total = chosen.reduce((sum, o) => sum + o.total, 0);
  const cashGuests = chosen.reduce((sum, o) => sum + o.guests, 0);
  const party = partyEdit ?? Math.min(cashGuests, MAX_PARTY_SINGLE);
  const nextStart = hall.occupancy
    .filter((r) => r.state === "booked" && r.tableIds.includes(tableId) && r.startMin > openedMin)
    .reduce<number | null>((min, r) => (min === null || r.startMin < min ? r.startMin : min), null);
  // Давно открытый чек: «до скольки» по умолчанию не в прошлом.
  const planned = cashDurationMin(openedMin, nextStart);
  const durationMin = durationEdit
    ?? (openedMin + planned > nowMin ? planned : Math.min(900, Math.ceil((nowMin + 30) / 30) * 30 - openedMin));
  // «До скольки»: получасовые отметки и значение по умолчанию.
  const ends = new Set<number>([openedMin + durationMin]);
  for (let end = Math.ceil((openedMin + 30) / 30) * 30; end <= openedMin + 900; end += 30) ends.add(end);
  const untilOptions = [...ends].sort((a, b) => a - b).map((end) => ({ value: String(end - openedMin), label: formatClock(end) }));
  const targets = day.tables.filter((t) => t.id !== tableId && !t.closedToday && !t.archived);

  const run = async (kind: "save" | "move" | "finish" | "add") => {
    if (busy || !table) return;
    if (party < 1) {
      setError("Укажите число гостей");
      return;
    }
    if (chosen.length === 0) {
      setError("Отметьте хотя бы один чек");
      return;
    }
    const target = kind === "move" ? targets.find((t) => t.id === moveTo) : undefined;
    if (kind === "move") {
      if (!target) return;
      const question = seatWarning(
        [sharedAt(target, hall.occupancy, nowMin, partyName, { untilMin: openedMin + durationMin })],
        cashierSeatQuestion([{ code: target.code, order: hall.cashier.get(target.id) }], day.timezone),
        "пересадить",
      );
      if (question && !(await confirm({ tone: "warning", ...question, confirmLabel: "Пересадить" }))) return;
    }
    setBusy(kind);
    setError(null);
    let saved: { id: string; revision: number; repeated?: boolean };
    try {
      saved = await hall.apply(await cashSeat(request, {
        tableId, openedAt: chosen.map((o) => o.openedAt), partySize: party, durationMin, guest: guest ? { id: guest.id } : null,
      }));
    } catch (e) {
      setError(errorText(e, "Не удалось сохранить посадку"));
      setBusy(null);
      return;
    }
    if (saved.repeated) toast.info("Посадка уже была записана раньше — проверьте гостя, число гостей и время");
    const at = { id: saved.id, revision: saved.revision };
    try {
      if (kind === "move" && target) {
        await hall.apply(await reservationCommand("move", { ...at, request: moveKeys.move, input: { tableIds: [target.id] } }));
        hall.flashTable(target.id);
        toast.success(`Гости теперь за столом ${target.code}`);
      } else if (kind === "finish") {
        const done = await hall.apply(await reservationCommand("finish", { ...at, request: moveKeys.finish, input: {} }));
        hall.flashTable(tableId, "success");
        toast.success(`Стол ${table.code} свободен`, {
          duration: UNDO_TOAST_MS,
          action: { label: "Отменить", onClick: () => void undo(done, tableId, "finish") },
        });
      } else {
        hall.flashTable(tableId);
        toast.success(`Стол ${table.code} занят · ${guestCount(party)}`);
        // Гости по кассе записаны — теперь вторая компания встанет рядом, а не вместо них.
        if (kind === "add") hall.requestSeat(table.id);
      }
    } catch (e) {
      // Посадка уже записана — дальше она обычная: повторить можно из неё.
      const what = kind === "move" ? "пересадить не удалось" : "закрыть стол не удалось";
      toast.error(`Посадка записана, но ${what}: ${errorText(e, "повторите из карточки стола")}`);
    }
    onClose();
  };

  // «Закрыть стол» и «Разместить ещё гостей» из меню: сразу, один раз; без числа гостей панель спросит его.
  const autoRun = useRef(false);
  useEffect(() => {
    if ((intent !== "finish" && intent !== "add") || autoRun.current || !canEdit || gone) return;
    autoRun.current = true;
    void run(intent);
  });

  return (
    <>
      <EditDrawer
        open={open}
        onOpenChange={(next) => { if (!next && !busy) onClose(); }}
        title={table ? `Стол ${table.code}` : "Стол"}
        description={`Гости по кассе, с ${formatClock(openedMin)}`}
        footer={canEdit ? (
          <>
            <Button variant="outline" disabled={busy !== null} status={busy === "finish" ? "pending" : undefined} onClick={() => void run("finish")}>
              Закрыть стол
            </Button>
            <Button disabled={busy !== null} status={busy === "save" ? "pending" : undefined} onClick={() => void run("save")}>
              Сохранить
            </Button>
          </>
        ) : undefined}
      >
        {restored && <p role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm">{RESTORED_TEXT}</p>}
        <div className="rounded-lg border px-4 py-3 text-sm">
          <p className="font-semibold tabular-nums">{cashTotalText(total)}</p>
          <p className="text-muted-foreground">
            {cashGuests > 0 ? `${guestCount(cashGuests)} по кассе` : "Гостей на кассе не указано"}
            {chosen[0]?.waiter ? `, официант ${chosen[0].waiter}` : ""}
          </p>
        </div>

        {canEdit && orders.length > 1 && (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-[13px] font-medium">Чеки этой компании</legend>
            {orders.map((o) => (
              <label key={o.openedAt} className="flex items-center gap-3 rounded-lg border px-3 py-2 text-sm tabular-nums">
                <Checkbox
                  checked={!skipped.includes(o.openedAt)}
                  onCheckedChange={(on) => setSkipped(on === true ? skipped.filter((x) => x !== o.openedAt) : [...skipped, o.openedAt])}
                />
                <span>с {formatClock(o.openedMin)}</span>
                <span className="text-muted-foreground">{guestCount(o.guests)}</span>
                <span className="ml-auto">{cashTotalText(o.total)}</span>
              </label>
            ))}
          </fieldset>
        )}

        {canEdit && (
          <>
            <div>
              <div className="mb-2 flex justify-between text-[13px] font-medium">
                Гость <span className="font-normal text-muted-foreground">необязательно</span>
              </div>
              {guest ? (
                <div className="flex items-center gap-3 rounded-lg border px-3 py-2">
                  <span className="min-w-0 flex-1 break-words text-sm font-semibold">{guest.name}</span>
                  <Button variant="ghost" size="icon" className="size-8 shrink-0" aria-label="Выбрать другого гостя" onClick={() => setGuest(null)}>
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
            <div>
              {moving ? (
                <>
                  <div className="mb-2 text-[13px] font-medium">Пересадить за стол</div>
                  <div className="flex items-center gap-2">
                    <OptionSelect
                      aria-label="Стол"
                      className="flex-1"
                      value={moveTo}
                      onValueChange={setMoveTo}
                      placeholder="Выберите стол"
                      options={targets.map((t) => ({ value: t.id, label: `${t.code} ${t.name}` }))}
                    />
                    <Button variant="outline" disabled={busy !== null || !moveTo} status={busy === "move" ? "pending" : undefined} onClick={() => void run("move")}>
                      Пересадить
                    </Button>
                  </div>
                </>
              ) : (
                <Button variant="outline" size="sm" onClick={() => setMoving(true)}>Пересадить</Button>
              )}
            </div>
          </>
        )}
        {/* Ещё компания за этот стол (499): на планшете правой кнопки нет. */}
        {canEdit && table && !table.closedToday && (
          <Button
            variant="ghost" size="sm" className="-ml-3 self-start justify-self-start text-muted-foreground"
            disabled={busy !== null} status={busy === "add" ? "pending" : undefined}
            onClick={() => void run("add")}
          >
            <Armchair />
            Разместить ещё гостей за стол {table.code}
          </Button>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </EditDrawer>
      {dialog}
    </>
  );
}
