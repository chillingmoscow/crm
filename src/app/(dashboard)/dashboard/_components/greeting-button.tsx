"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Copy, PartyPopper, Send } from "lucide-react";
import { toast } from "sonner";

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
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { unwrapAction } from "@/lib/actions/result";
import { deploySafe, useDeployDraft, useRestoredDraft } from "@/lib/deploy/client";
import { classifyActionFailure, RESTORED_TEXT } from "@/lib/deploy/failure";
import { GREETING_MAX, greetingNotice, greetingText } from "@/lib/home/greeting-card";
import type { Celebration } from "@/lib/home/today";

import { prepareGreeting as prepareRaw, sendGreeting as sendRaw, type GreetingSetup } from "../celebration-actions";

const prepareGreeting = deploySafe(prepareRaw);
const sendGreeting = deploySafe(sendRaw);

const UNCONFIRMED = "Telegram не подтвердил отправку. Проверьте чат, прежде чем поздравлять ещё раз";

const errorText = (error: unknown, fallback: string) =>
  error instanceof Error && /[а-яё]/i.test(error.message) ? error.message : fallback;

/**
 * «Поздравить» у сегодняшнего праздника: окно с готовым текстом, который можно поправить.
 * В чат сообщение уходит только по «Отправить в чат»; нет чата или права — «Скопировать текст».
 */
export function GreetingButton({ kind, userId, name, years }: Pick<Celebration, "kind" | "userId" | "name" | "years">) {
  const form = `home.greeting.${kind}.${userId}`;
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [setup, setSetup] = useState<GreetingSetup | null>(null);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Отправлено или, возможно, отправлено: второй раз из этого окна сообщение не уйдёт.
  const [locked, setLocked] = useState(false);
  const [afterUpdate, setAfterUpdate] = useState(false);
  // Второе нажатие до перерисовки: состояние ещё старое, ref — уже нет.
  const busy = useRef(false);

  useDeployDraft(form, open && !locked, text);
  const [restored, dropRestored] = useRestoredDraft<string>(form);

  const show = useCallback(
    async (initial: string, fromDraft = false) => {
      if (busy.current) return;
      busy.current = true;
      setLoading(true);
      try {
        setSetup(unwrapAction(await prepareGreeting(kind, userId)));
        setText(initial);
        setError(null);
        setLocked(false);
        setAfterUpdate(fromDraft);
        setOpen(true);
      } catch (e) {
        toast.error(errorText(e, "Не удалось подготовить поздравление"));
      } finally {
        busy.current = false;
        setLoading(false);
      }
    },
    [kind, userId],
  );

  // Приложение обновилось с открытым окном — открываем его с тем же текстом.
  useEffect(() => {
    if (restored === null) return;
    dropRestored();
    if (typeof restored === "string") void show(restored.slice(0, GREETING_MAX), true);
  }, [restored, dropRestored, show]);

  const send = async () => {
    if (busy.current || locked || !text.trim()) return;
    busy.current = true;
    setSending(true);
    setError(null);
    try {
      const { unconfirmed } = unwrapAction(await sendGreeting(kind, userId, text, setup?.last?.at ?? null));
      setLocked(true);
      if (unconfirmed) setError(UNCONFIRMED);
      else {
        setOpen(false);
        toast.success("Поздравление отправлено");
      }
    } catch (e) {
      // Ответ не дошёл до браузера — сообщение могло уйти, поэтому второй раз не даём.
      const lost = classifyActionFailure(e) !== null;
      if (lost) setLocked(true);
      setError(lost ? UNCONFIRMED : errorText(e, "Не удалось отправить поздравление"));
      // Отказать могли из-за чужой отправки: показываем её, и повтор — уже осознанный.
      if (!lost) {
        const fresh = await prepareGreeting(kind, userId).catch(() => null);
        if (fresh?.ok) setSetup(fresh.data);
      }
    } finally {
      busy.current = false;
      setSending(false);
    }
  };

  const copy = () =>
    void navigator.clipboard.writeText(text).then(
      () => toast.success("Текст скопирован"),
      () => toast.error("Не удалось скопировать"),
    );

  const canSend = !!setup && !setup.blocked;
  const empty = !text.trim();

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="shrink-0"
        aria-label={`Поздравить: ${name}`}
        status={loading ? "pending" : "idle"}
        onClick={() => void show(greetingText({ kind, name, years }))}
      >
        Поздравить
      </Button>
      <Dialog open={open} onOpenChange={(next) => !sending && setOpen(next)}>
        <DialogContent
          onKeyDown={(event) => {
            if (!canSend || !isConfirmHotkey(hotkeyEventFrom(event))) return;
            if (hotkeyFromPopup(event.target as HTMLElement)) return;
            event.preventDefault();
            void send();
          }}
        >
          <DialogHeader>
            <DialogIcon tone="default" icon={PartyPopper} />
            <DialogTitle>{canSend ? `Поздравить в чате «${setup.chatTitle}»` : "Текст поздравления"}</DialogTitle>
            <DialogDescription>
              {canSend
                ? "Поправьте текст, если нужно. Сообщение увидят все в чате"
                : setup?.blocked === "permission"
                  ? "Отправлять в рабочий чат может тот, кто редактирует данные сотрудников. Скопируйте текст и поздравьте сами"
                  : "Рабочий чат не подключён. Скопируйте текст и поздравьте сами. Чат выбирают в «Настройки → Интеграции → Telegram»"}
            </DialogDescription>
          </DialogHeader>
          {afterUpdate && !error ? (
            <p role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-[13px]">
              {RESTORED_TEXT}
            </p>
          ) : null}
          {setup?.last && !locked ? (
            <p role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-[13px]">
              {greetingNotice(setup.last)}
            </p>
          ) : null}
          <Field label="Текст" error={error}>
            {(control) => (
              <Textarea
                {...control}
                rows={6}
                maxLength={GREETING_MAX}
                value={text}
                disabled={sending}
                onChange={(e) => setText(e.target.value)}
              />
            )}
          </Field>
          {canSend ? (
            <Button type="button" variant="ghost" size="sm" className="self-start" disabled={sending || empty} onClick={copy}>
              <Copy aria-hidden />
              Скопировать текст
            </Button>
          ) : null}
          <DialogFooter hint={canSend ? <DialogHotkeyHint keys={["⌘", "↵"]} label="отправить" /> : undefined}>
            <Button type="button" variant="outline" disabled={sending} onClick={() => setOpen(false)}>
              {canSend && !locked ? "Отмена" : "Закрыть"}
            </Button>
            {!canSend ? (
              <Button type="button" disabled={empty} onClick={copy}>
                <Copy aria-hidden />
                Скопировать текст
              </Button>
            ) : null}
            {canSend ? (
              <Button type="button" disabled={sending || locked || empty} onClick={() => void send()}>
                <Send aria-hidden />
                {sending ? "Отправляем…" : "Отправить в чат"}
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
