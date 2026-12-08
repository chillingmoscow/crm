"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { Check, ChevronLeft } from "lucide-react";
import { toast } from "sonner";
import { PartySizeInput } from "@/components/crm/party-size-input";
import { TimeCombobox } from "@/components/shared/time-combobox";
import { Button } from "@/components/ui/button";
import { DrawerSection } from "@/components/ui/drawer-blocks";
import { Textarea } from "@/components/ui/textarea";
import { errorText } from "@/lib/actions/error-text";
import { takeRestoredDraft, useDeployDraft } from "@/lib/deploy/client";
import { RESTORED_TEXT } from "@/lib/deploy/failure";
import { pluralRu } from "@/lib/format/plural";
import { contactValid } from "@/lib/hall/booking";
import { isEvent, MAX_PARTY_EVENT, MAX_PARTY_SINGLE } from "@/lib/hall/event";
import type { HallDayReservation } from "@/lib/hall/map";
import { nextOnTables } from "@/lib/hall/mini-card";
import { leaveOptions, parseLeave, seatedEditInput, type SeatedChanges } from "@/lib/hall/seated-edit";
import { formatClock, formatDuration } from "@/lib/hall/time";
import { cn } from "@/lib/utils";
import { BookingStepGuest } from "./booking-step-guest";
import { FooterNote, TablesFooter } from "./booking-step-tables";
import { reservationCommand } from "./hall-actions";
import { useHall } from "./hall-context";
import type { PanelParts } from "./reservation-edit";
import { firstName, GuestAvatar, noGuestText } from "./table-card";
import { useRequestKeys } from "./use-reservation-actions";

/** Имя черновика «Изменить» у сидящих (безопасная выкатка, src/lib/deploy/client.ts). */
export const SEATED_DRAFT_FORM = "hall.seated";

export type SeatedDraft = { reservationId: string; changes: SeatedChanges; keys: Record<string, string> };

/**
 * «Изменить» у тех, кто уже сидит: число гостей, «Уйдут в», гость и пожелания одним экраном
 * (правила — `seated-edit.ts`). Пока форма открыта, нетронутые поля следуют за живым резервом.
 */
export function useSeatedEdit({
  r, active, gone, onBack, onSaved, onClosed,
}: {
  r: HallDayReservation;
  /** Правка открыта на экране. */
  active: boolean;
  gone: boolean;
  onBack: () => void;
  onSaved: () => void;
  /** Стол закрыли или резерв пропал: вернуться в просмотр (текст уже показан). */
  onClosed: () => void;
}) {
  const hall = useHall();
  const { day, nowMin } = hall;
  const { requestFor, snapshot, adopt } = useRequestKeys();
  const [changes, setChanges] = useState<SeatedChanges>({});
  // Открыт поиск другого гостя вместо записанного.
  const [searching, setSearching] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const noteId = useId();

  const begin = useCallback(() => {
    const d = takeRestoredDraft<SeatedDraft>(SEATED_DRAFT_FORM);
    const mine = d && d.reservationId === r.id ? d : null;
    if (mine) adopt(mine.keys);
    setChanges(mine?.changes ?? {});
    setSearching(!!mine?.changes.guest);
    setRestored(!!mine);
    setError(null);
  }, [r.id, adopt]);

  useEffect(() => {
    if (!active || pending) return;
    if (gone) toast.info("Резерв перенесли или удалили — правка закрыта");
    else if (r.state !== "seated") toast.info("Стол уже закрыли — правка не сохранится");
    else return;
    onClosed();
  }, [active, gone, pending, r.state, onClosed]);

  useDeployDraft(SEATED_DRAFT_FORM, active, { reservationId: r.id, changes, keys: snapshot() } satisfies SeatedDraft);

  const input = seatedEditInput(r, changes);
  const dirty = Object.keys(input).length > 0;
  const guest = changes.guest;
  const guestOk = guest?.kind !== "new" || (guest.name.trim() !== "" && contactValid(guest.contactKind, guest.contact));
  const party = changes.party ?? r.partySize;
  const endMin = changes.endMin ?? r.startMin + r.durationMin;
  const next = nextOnTables(r, day.reservations);
  // Сидящих продлевают и поверх следующего резерва — об этом видно до сохранения.
  const overlaps = next !== null && endMin > next.startMin;

  const save = async () => {
    if (pending || !dirty || !guestOk) return;
    setPending(true);
    setError(null);
    try {
      const key = `update:${r.id}:${r.revision}:${JSON.stringify(input)}`;
      await hall.apply(await reservationCommand("update", { id: r.id, revision: r.revision, request: requestFor(key), input }));
      toast.success("Изменения сохранены");
      onSaved();
    } catch (e) {
      setError(errorText(e, "Не удалось сохранить изменения. Проверьте соединение и повторите"));
    } finally {
      setPending(false);
    }
  };

  const parts: PanelParts = {
    title: "Правка посадки",
    description: `${r.guest?.name ?? noGuestText(r)} · с ${formatClock(r.startMin)}`,
    body: (
      <div className="flex flex-col gap-5">
        {restored && (
          <p role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-[13px]">
            {RESTORED_TEXT}
          </p>
        )}
        {error && (
          <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-[13px] text-destructive">
            {error}
          </p>
        )}
        <DrawerSection title="Сколько гостей">
          <div className="flex items-center gap-1">
            <PartySizeInput
              value={party}
              max={isEvent(r) ? MAX_PARTY_EVENT : MAX_PARTY_SINGLE}
              onChange={(n) => setChanges((c) => ({ ...c, party: n }))}
            />
            <span className="ml-1 text-sm text-muted-foreground">{pluralRu(party, "гость", "гостя", "гостей")}</span>
          </div>
        </DrawerSection>

        <DrawerSection title="Время">
          <TimeCombobox
            label="Уйдут в"
            placeholder="Например, 23:00"
            inputMode="numeric"
            value={endMin}
            onChange={(m) => setChanges((c) => ({ ...c, endMin: m }))}
            options={leaveOptions(r, nowMin)}
            parse={(text) => parseLeave(text, r, nowMin, day.dayStartHour)}
            format={formatClock}
            suffix={formatDuration(endMin - r.startMin)}
          />
          <p className={cn("text-[13px]", overlaps ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
            {next
              ? `Дальше на ${next.tableIds.length > 1 ? "этих столах" : "этом столе"} резерв в ${formatClock(next.startMin)} · ${firstName(next.guest)}`
              : "Дальше на этом столе резервов нет"}
          </p>
        </DrawerSection>

        {r.guest && !searching ? (
          <DrawerSection title="Гость">
            <div className="flex items-center gap-3">
              <GuestAvatar guest={r.guest} />
              <span className="min-w-0 flex-1 break-words text-sm">{r.guest.name}</span>
              <Button variant="outline" size="sm" onClick={() => setSearching(true)}>Другой гость</Button>
            </div>
          </DrawerSection>
        ) : (
          <>
            <BookingStepGuest
              title="Гость"
              hint="Найдите гостя по имени или телефону. Нет в базе — заведите нового"
              autoFocus={false}
              value={changes.guest ?? null}
              onChange={(g) => setChanges((c) => ({ ...c, guest: g ?? undefined }))}
              onContinue={() => {}}
            />
            {r.guest && (
              <Button
                variant="ghost"
                size="sm"
                className="-ml-3 -mt-3 self-start text-muted-foreground"
                onClick={() => { setSearching(false); setChanges((c) => ({ ...c, guest: undefined })); }}
              >
                Оставить {firstName(r.guest)}
              </Button>
            )}
          </>
        )}

        <DrawerSection title="Пожелания">
          <Textarea
            aria-label="Пожелания"
            placeholder="Например: будет торт, отмечают день рождения"
            maxLength={2000}
            value={changes.wishes ?? r.wishes ?? ""}
            onChange={(e) => setChanges((c) => ({ ...c, wishes: e.target.value }))}
          />
        </DrawerSection>
      </div>
    ),
    footer: (
      <TablesFooter
        summary={<FooterNote id={noteId}>{!guestOk && <span className="text-amber-700 dark:text-amber-400">Укажите имя гостя и проверьте контакт</span>}</FooterNote>}
      >
        <Button variant="ghost" className="mr-auto" onClick={onBack}><ChevronLeft />Назад</Button>
        <Button disabled={!dirty || !guestOk} aria-describedby={guestOk ? undefined : noteId} status={pending ? "pending" : undefined} onClick={() => void save()}>
          <Check />
          Сохранить
        </Button>
      </TablesFooter>
    ),
    dirty,
  };

  return { parts, begin };
}
