"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { Check, ChevronLeft, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { PartySizeInput } from "@/components/crm/party-size-input";
import { TimeCombobox } from "@/components/shared/time-combobox";
import { Button } from "@/components/ui/button";
import { DrawerSection } from "@/components/ui/drawer-blocks";
import { PersonAvatar } from "@/components/people/person-avatar";
import { Textarea } from "@/components/ui/textarea";
import { errorText } from "@/lib/actions/error-text";
import { unwrapAction } from "@/lib/actions/result";
import { takeRestoredDraft, useDeployDraft } from "@/lib/deploy/client";
import { RESTORED_TEXT } from "@/lib/deploy/failure";
import { pluralRu } from "@/lib/format/plural";
import { isEvent, MAX_PARTY_EVENT, MAX_PARTY_SINGLE } from "@/lib/hall/event";
import type { HallDayReservation } from "@/lib/hall/map";
import { nextOnTables } from "@/lib/hall/reservations";
import { guestInput } from "@/lib/hall/booking";
import {
  addPerson, draftChangesFor, leaveOptions, parseLeave, removePerson, seatedEditInput, seatedPeople, type SeatedChanges,
} from "@/lib/hall/seated-edit";
import { formatClock, formatDuration } from "@/lib/hall/time";
import { cn } from "@/lib/utils";
import { BookingStepGuest } from "./booking-step-guest";
import { FooterNote, TablesFooter } from "./booking-step-tables";
import { reservationCommand, reservationCompanions, seatGuest } from "./hall-actions";
import { useHall } from "./hall-context";
import type { PanelParts } from "./reservation-edit";
import { firstName, GuestAvatar, noGuestText } from "./table-card";
import { useRequestKeys } from "./use-reservation-actions";

/** Имя черновика «Изменить» у сидящих (безопасная выкатка, src/lib/deploy/client.ts). */
export const SEATED_DRAFT_FORM = "hall.seated";

export type SeatedDraft = { reservationId: string; changes: SeatedChanges; keys: Record<string, string> };

/**
 * «Изменить» у тех, кто уже сидит: число гостей, «Уйдут в», гости и пожелания одним экраном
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
  // Открыт поиск ещё одного гостя.
  const [searching, setSearching] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const noteId = useId();

  const begin = useCallback(() => {
    const d = takeRestoredDraft<SeatedDraft>(SEATED_DRAFT_FORM);
    const mine = d && d.reservationId === r.id ? d : null;
    if (mine) adopt(mine.keys);
    const kept = mine ? draftChangesFor(r, mine.changes) : {};
    setChanges(kept);
    setSearching(!!kept.adding);
    setRestored(!!mine);
    setError(null);
  }, [r, adopt]);

  useEffect(() => {
    if (!active || pending) return;
    if (gone) toast.info("Резерв перенесли или удалили — правка закрыта");
    else if (r.state !== "seated") toast.info("Стол уже закрыли — правка не сохранится");
    else return;
    onClosed();
  }, [active, gone, pending, r.state, onClosed]);

  useDeployDraft(SEATED_DRAFT_FORM, active, { reservationId: r.id, changes, keys: snapshot() } satisfies SeatedDraft);

  const { update, companions, ok: guestOk } = seatedEditInput(r, changes);
  const updates = Object.keys(update).length > 0;
  const dirty = updates || companions !== null;
  // Кто уже в списке (без того, кого сейчас набирают в поиске).
  const people = seatedPeople(r, { ...changes, adding: undefined });
  const search = searching || people.length === 0;
  const party = changes.party ?? r.partySize;
  const endMin = changes.endMin ?? r.startMin + r.durationMin;
  const next = nextOnTables(r, day.reservations);
  // Сидящих продлевают и поверх следующего резерва — об этом видно до сохранения.
  const overlaps = next !== null && endMin > next.startMin;

  const save = async () => {
    if (pending || !dirty || !guestOk) return;
    setPending(true);
    setError(null);
    const failed = "Не удалось сохранить изменения. Проверьте соединение и повторите";
    let input = seatedEditInput(r, changes);
    try {
      const typed = changes.adding;
      if (typed?.kind === "new") {
        // Сначала гость получает карточку: дальше и повтор, и соседи по списку узнают его по id.
        const guest = guestInput(typed);
        const { id } = unwrapAction(await seatGuest(requestFor(`guest:${r.id}:${JSON.stringify(guest)}`), guest));
        const there = people.find((p) => p.kind === "existing" && p.guest.id === id);
        const next = addPerson(changes, { kind: "existing", guest: { id, name: typed.name.trim() } });
        setChanges(next);
        setSearching(false);
        input = seatedEditInput(r, next);
        if (there?.kind === "existing") toast.info(`Гость с этим телефоном уже за столом: ${there.guest.name}`);
        if (Object.keys(input.update).length === 0 && input.companions === null) return;
      }
      const { update, companions } = input;
      const updates = Object.keys(update).length > 0;
      let revision = r.revision;
      if (updates) {
        const key = `update:${r.id}:${r.revision}:${JSON.stringify(update)}`;
        const out = await reservationCommand("update", { id: r.id, revision, request: requestFor(key), input: update });
        if (companions === null || !out.ok) await hall.apply(out);
        else revision = out.data.revision;
      }
      if (companions !== null) {
        const key = `companions:${r.id}:${JSON.stringify(companions)}`;
        try {
          await hall.apply(await reservationCompanions(r.id, revision, requestFor(key), companions));
        } catch (e) {
          if (!updates) throw e;
          // Остальное уже записано: форму закрываем, чтобы не сохранить это второй раз.
          toast.error(`Изменения сохранены, а список гостей — нет. ${errorText(e, failed)}`);
          onSaved();
          return;
        }
      }
      toast.success("Изменения сохранены");
      onSaved();
    } catch (e) {
      const text = errorText(e, failed);
      const main = seatedPeople(r, changes)[0];
      const promoted = input.update.guest && main?.kind === "existing" ? r.companions.find((g) => g.id === main.guest.id) : undefined;
      setError(
        promoted && text === "Гость недоступен"
          ? `Не получилось сделать главным: карточка «${promoted.name}» в архиве. Уберите это имя из списка — главным станет следующий`
          : text,
      );
    } finally {
      setPending(false);
    }
  };

  // Индекс — по списку на экране, без того, кого набирают в поиске (он в конце).
  const remove = (index: number) => setChanges((c) => removePerson(r, c, index));
  const closeSearch = () => {
    setSearching(false);
    setChanges((c) => ({ ...c, adding: undefined }));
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

        {people.length > 0 && (
          <DrawerSection title={people.length > 1 ? "Гости" : "Гость"}>
            <ul className="flex flex-col gap-2">
              {people.map((p, i) => {
                const name = p.kind === "existing" ? p.guest.name : p.name;
                const known = p.kind === "existing" && p.guest.id === r.guest?.id ? r.guest : null;
                return (
                  <li key={p.kind === "existing" ? p.guest.id : `new-${i}`} className="flex items-center gap-3">
                    {known ? <GuestAvatar guest={known} /> : <PersonAvatar name={name} interactive={false} />}
                    <div className="min-w-0 flex-1">
                      <div className="break-words text-sm">{name}</div>
                      {i === 0 && people.length > 1 && <div className="text-xs text-muted-foreground">главный гость</div>}
                    </div>
                    <Button variant="ghost" size="icon" aria-label={`Убрать: ${name}`} onClick={() => remove(i)}><X /></Button>
                  </li>
                );
              })}
            </ul>
            {!search && (
              <Button variant="outline" size="sm" onClick={() => setSearching(true)}>
                <Plus />
                Добавить гостя
              </Button>
            )}
          </DrawerSection>
        )}
        {search && (
          <>
            <BookingStepGuest
              title={people.length > 0 ? "Ещё один гость" : "Гость"}
              hint="Найдите гостя по имени или телефону. Нет в базе — заведите нового"
              autoFocus={people.length > 0}
              value={changes.adding?.kind === "new" ? changes.adding : null}
              onChange={(g) => {
                if (g?.kind === "existing") {
                  setSearching(false);
                  setChanges((c) => addPerson(c, g));
                } else setChanges((c) => ({ ...c, adding: g ?? undefined }));
              }}
              onContinue={() => {}}
            />
            {people.length > 0 ? (
              <Button variant="ghost" size="sm" className="-ml-3 -mt-3 self-start text-muted-foreground" onClick={closeSearch}>
                Не добавлять
              </Button>
            ) : r.guest && (
              <Button
                variant="ghost"
                size="sm"
                className="-ml-3 -mt-3 self-start text-muted-foreground"
                onClick={() => { setSearching(false); setChanges((c) => ({ ...c, removed: undefined, added: undefined, adding: undefined })); }}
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
