"use client";
import { useRef, useState } from "react";
import { Check, Combine } from "lucide-react";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { FriendAvatar, GuestSearch } from "@/components/crm/guest-notes";
import { Button } from "@/components/ui/button";
import { randomUuid } from "@/lib/hall/uuid";
import { cn } from "@/lib/utils";
import type { GuestFriend } from "@/lib/guests/types";

type Keep = "this" | "picked";

/**
 * «Объединить с другим гостем» (вкладка «Опасная зона», только владельцу): найти вторую
 * карточку того же человека, выбрать, какая остаётся, и подтвердить. Вторая карточка
 * объединяется с оставленной и уходит в архив; отменить нельзя. Объединяет вызывающий
 * (`onMerge`), он же переходит на оставленную карточку.
 */
export function GuestMergeDialog({
  open,
  onOpenChange,
  guest,
  find,
  onMerge,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Карточка, с которой открыли окно. */
  guest: GuestFriend;
  find: (query: string) => Promise<GuestFriend[]>;
  /** Объединить: `keep` остаётся, `drop` уходит в архив; `request` — ключ запроса. Ошибка — исключением. */
  onMerge: (input: { keep: string; drop: string; request: string }) => Promise<void>;
}) {
  const [picked, setPicked] = useState<GuestFriend | null>(null);
  const [keep, setKeep] = useState<Keep | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Ключ запроса на одну и ту же пару и направление: повтор после сбоя сети вернёт
  // прежний ответ, а не объединит дважды. Другой выбор — новый ключ.
  const request = useRef<{ key: string; id: string } | null>(null);

  const kept = keep === "this" ? guest : keep === "picked" ? picked : null;
  const dropped = keep === "this" ? picked : keep === "picked" ? guest : null;

  function reset() {
    setPicked(null);
    setKeep(null);
    setError(null);
  }

  async function confirm() {
    if (!kept || !dropped) return;
    const key = `${kept.id}:${dropped.id}`;
    if (request.current?.key !== key) request.current = { key, id: randomUuid() };
    setBusy(true);
    setError(null);
    try {
      await onMerge({ keep: kept.id, drop: dropped.id, request: request.current.id });
      request.current = null;
      reset();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось объединить карточки");
    } finally {
      setBusy(false);
    }
  }

  const option = (value: Keep, label: string, g: GuestFriend) => (
    <button
      type="button"
      role="radio"
      aria-checked={keep === value}
      disabled={busy}
      onClick={() => {
        setKeep(value);
        setError(null);
      }}
      className={cn(
        "flex w-full items-center gap-3 rounded-md border px-3 py-2 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none",
        keep === value ? "border-brand/30 bg-brand/5 dark:border-brand/40 dark:bg-brand/10" : "border-border",
      )}
    >
      <FriendAvatar friend={g} className="size-8 text-[11px]" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{label}</span>
        <span className="block break-words text-xs text-muted-foreground">
          {g.name}
          {g.hint ? ` · ${g.hint}` : ""}
        </span>
      </span>
      {keep === value && <Check className="size-4 shrink-0 text-brand" aria-hidden />}
    </button>
  );

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => {
        if (busy) return;
        if (!o) reset();
        onOpenChange(o);
      }}
      icon={Combine}
      destructive
      title="Объединить с другим гостем?"
      description={
        kept && dropped
          ? `Карточка «${dropped.name}» будет объединена с «${kept.name}» и уйдёт в архив. Отменить нельзя.`
          : "Найдите вторую карточку того же человека и выберите, какая останется"
      }
      confirmLabel="Объединить карточки"
      pendingLabel="Объединяем…"
      busy={busy}
      confirmDisabled={!kept || !dropped}
      error={error}
      onConfirm={() => void confirm()}
    >
      {!picked ? (
        <GuestSearch
          find={find}
          exclude={(g) => g.id === guest.id}
          onSelect={(g) => {
            setPicked(g);
            setKeep(null);
            setError(null);
          }}
          className="rounded-md border [&_[cmdk-list]]:max-h-60"
        />
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-medium">Какая карточка останется</p>
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={reset}>
              Другой гость
            </Button>
          </div>
          <div role="radiogroup" aria-label="Какая карточка останется" className="flex flex-col gap-2">
            {option("this", "Оставить эту", guest)}
            {option("picked", "Оставить выбранную", picked)}
          </div>
          <p className="text-xs text-muted-foreground">
            Визиты, заметки, знакомые и карта Quick Resto перейдут к оставленной карточке, пустые поля анкеты
            заполнятся из второй
          </p>
        </div>
      )}
    </ConfirmDialog>
  );
}
