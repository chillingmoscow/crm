"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BellOff, PhoneCall } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { SegmentSwitch } from "@/components/shared/segment-switch";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogHotkeyHint,
  DialogIcon,
  DialogTitle,
} from "@/components/ui/dialog";
import { hotkeyEventFrom, hotkeyFromPopup, isConfirmHotkey } from "@/components/ui/dialog-tone";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { unwrapAction } from "@/lib/actions/result";
import { deploySafe, useDeployDraft, useRestoredDraft } from "@/lib/deploy/client";
import { RESTORED_TEXT } from "@/lib/deploy/failure";
import {
  CONTACT_CHANNELS,
  CONTACT_CHANNEL_LABELS,
  CONTACT_OUTCOME_MAX,
  type ContactChannel,
} from "@/lib/guests/win-back";
import { randomUuid } from "@/lib/hall/uuid";
import { guestContactCommand as guestContactCommandRaw } from "../actions";

// Пишущее действие — через `deploySafe`: сбой «старая страница» перезагружает экран с
// черновиком окна «Связались» (src/lib/deploy/client.ts).
const guestContactCommand = deploySafe(guestContactCommandRaw);

/**
 * Ключ черновика окна «Связались» — прежний, со страницы «Кого вернуть» (500): черновик,
 * сохранённый там перед обновлением приложения, откроется здесь (старый адрес ведёт сюда).
 */
const CONTACT_FORM = "guests.return.contact";
type ContactDraft = { guestId: string; name: string; channel: ContactChannel; outcome: string; request: string };
type ContactForm = ContactDraft & { restored: boolean };

/** Гость для окна: id и имя (подпись в окне). */
export type ContactGuest = { id: string; name: string };

/**
 * «Связались» (окно) и «Не беспокоить» (подтверждение) из меню строки списка гостей.
 * Ключ запроса — на открытое окно, а не на ввод; после записи — `onDone`, где экран
 * перечитывает список и числа вкладок серверным действием (CLAUDE.md, «Запись адреса…»).
 */
export function useGuestContactActions({
  venueId,
  onDone,
}: {
  venueId: string;
  onDone: () => Promise<unknown> | void;
}): { openContact: (g: ContactGuest) => void; askDnd: (g: ContactGuest) => void; dialogs: ReactNode } {
  // ── «Связались» ───────────────────────────────────────────
  const [contact, setContact] = useState<ContactForm | null>(null);
  const [contactBusy, setContactBusy] = useState(false);
  const [contactError, setContactError] = useState<string | null>(null);
  useDeployDraft(
    CONTACT_FORM,
    !!contact,
    contact &&
      ({
        guestId: contact.guestId,
        name: contact.name,
        channel: contact.channel,
        outcome: contact.outcome,
        request: contact.request,
      } satisfies ContactDraft),
  );
  // Окно было открыто, когда приложение обновилось: открываем его снова с введённым и тем
  // же ключом запроса (повтор не запишет контакт дважды).
  const [restored, dropRestored] = useRestoredDraft<ContactDraft>(CONTACT_FORM);
  useEffect(() => {
    if (!restored) return;
    dropRestored();
    if (typeof restored.guestId !== "string" || typeof restored.request !== "string") return;
    setContact({
      guestId: restored.guestId,
      name: restored.name ?? "Гость без имени",
      channel: (CONTACT_CHANNELS as readonly string[]).includes(restored.channel) ? restored.channel : "call",
      outcome: typeof restored.outcome === "string" ? restored.outcome.slice(0, CONTACT_OUTCOME_MAX) : "",
      request: restored.request,
      restored: true,
    });
  }, [restored, dropRestored]);
  const openContact = (g: ContactGuest) => {
    setContactError(null);
    setContact({ guestId: g.id, name: g.name, channel: "call", outcome: "", request: randomUuid(), restored: false });
  };
  const closeContact = () => {
    if (contactBusy) return;
    setContact(null);
    setContactError(null);
  };
  async function saveContact() {
    if (!contact || contactBusy) return;
    setContactBusy(true);
    setContactError(null);
    try {
      const done = unwrapAction(
        await guestContactCommand({
          venue: venueId,
          action: "contacted",
          guest: contact.guestId,
          channel: contact.channel,
          outcome: contact.outcome.trim() || null,
          request: contact.request,
        }),
      );
      // Повтор после обновления с поправленным вводом (`repeated`): записан прежний контакт.
      setContact(null);
      toast.success(done.repeated ? "Контакт уже был отмечен" : "Отмечено");
      await onDone();
    } catch (e) {
      setContactError(e instanceof Error ? e.message : "Не удалось отметить контакт");
    } finally {
      setContactBusy(false);
    }
  }

  // ── «Не беспокоить» ───────────────────────────────────────
  const [dnd, setDnd] = useState<{ guestId: string; name: string; request: string } | null>(null);
  const [dndBusy, setDndBusy] = useState(false);
  const [dndError, setDndError] = useState<string | null>(null);
  // Имена в заголовках держатся, пока окна закрываются (анимация), а не мигают пустыми.
  const contactName = useRef("");
  if (contact) contactName.current = contact.name;
  const dndName = useRef("");
  if (dnd) dndName.current = dnd.name;
  const askDnd = (g: ContactGuest) => {
    setDndError(null);
    setDnd({ guestId: g.id, name: g.name, request: randomUuid() });
  };
  async function saveDnd() {
    if (!dnd || dndBusy) return;
    setDndBusy(true);
    setDndError(null);
    try {
      unwrapAction(await guestContactCommand({ venue: venueId, action: "dnd_set", guest: dnd.guestId, request: dnd.request }));
      setDnd(null);
      toast.success("Отмечено «Не беспокоить»");
      await onDone();
    } catch (e) {
      setDndError(e instanceof Error ? e.message : "Не удалось сохранить «Не беспокоить»");
    } finally {
      setDndBusy(false);
    }
  }

  const dialogs = (
    <>
      <Dialog open={!!contact} onOpenChange={(o) => !o && closeContact()}>
        <DialogContent
          onKeyDown={(event) => {
            if (!isConfirmHotkey(hotkeyEventFrom(event))) return;
            if (hotkeyFromPopup(event.target as HTMLElement)) return;
            event.preventDefault();
            event.stopPropagation();
            void saveContact();
          }}
        >
          <DialogHeader>
            <DialogIcon tone="default" icon={PhoneCall} />
            <DialogTitle>Связались с гостем</DialogTitle>
            <DialogDescription className="break-words">
              {contactName.current}. На вкладке статуса гость опустится вниз с пометкой, пока не пройдёт
              срок или он не придёт
            </DialogDescription>
          </DialogHeader>
          {contact && (
            <div className="space-y-4">
              {contact.restored && !contactError && (
                <p role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-[13px]">
                  {RESTORED_TEXT}
                </p>
              )}
              <div className="space-y-1.5">
                <Label id="guest-contact-channel">Как связались</Label>
                <SegmentSwitch
                  ariaLabel="Как связались"
                  value={contact.channel}
                  onChange={(channel) => setContact((c) => (c ? { ...c, channel } : c))}
                  options={CONTACT_CHANNELS.map((c) => ({ value: c, label: CONTACT_CHANNEL_LABELS[c] }))}
                  disabled={contactBusy}
                  className="flex w-full"
                  buttonClassName="flex-1 px-2 text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="guest-contact-outcome">Итог</Label>
                <Textarea
                  id="guest-contact-outcome"
                  rows={3}
                  maxLength={CONTACT_OUTCOME_MAX}
                  placeholder="Например: обещал прийти в пятницу"
                  value={contact.outcome}
                  disabled={contactBusy}
                  onChange={(e) => setContact((c) => (c ? { ...c, outcome: e.target.value } : c))}
                />
                <p className="text-xs text-muted-foreground">Необязательно. Попадёт в заметки гостя</p>
              </div>
              {contactError && (
                <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-[13px] text-destructive">
                  {contactError}
                </p>
              )}
            </div>
          )}
          <DialogFooter hint={<DialogHotkeyHint keys={["⌘", "↵"]} label="сохранить" />}>
            <Button type="button" variant="outline" onClick={closeContact} disabled={contactBusy}>
              Отмена
            </Button>
            <Button type="button" onClick={() => void saveContact()} disabled={contactBusy}>
              {contactBusy ? "Сохраняем…" : "Сохранить"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!dnd}
        onOpenChange={(o) => {
          if (!o && !dndBusy) {
            setDnd(null);
            setDndError(null);
          }
        }}
        title={`Не беспокоить гостя «${dndName.current}»?`}
        description="Во всех заведениях гость будет внизу вкладок статусов с пометкой, контакты с ним не отмечают. Снять отметку можно в карточке гостя"
        confirmLabel="Не беспокоить"
        pendingLabel="Сохраняем…"
        tone="warning"
        icon={BellOff}
        busy={dndBusy}
        error={dndError}
        onConfirm={() => void saveDnd()}
      />
    </>
  );
  return { openContact, askDnd, dialogs };
}
