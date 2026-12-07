"use client";

import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog, type DialogConsequence } from "@/components/shared/confirm-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { errorText } from "@/lib/actions/error-text";
import { unwrapAction } from "@/lib/actions/result";
import type { HallDayReservation } from "@/lib/hall/map";
import { formatClock } from "@/lib/hall/time";
import type { HallTable } from "@/lib/hall/types";
import { deleteReservation, reservationDeletePreview } from "./hall-actions";
import { useHall } from "./hall-context";

export type DeleteTarget = { r: HallDayReservation; tables: HallTable[] };

/**
 * «Удалить резерв?» (право удалять резервы). Причина обязательна. При открытии база
 * говорит, что уйдёт вместе с резервом: заметки к нему и гость, которого создал сам резерв
 * (`reservationDeletePreview`). Такого гостя предлагается удалить тоже (флажок включён);
 * при удалении база проверяет это заново. Ошибка остаётся в окне.
 */
export function DeleteReservationDialog({ target, onClose }: { target: DeleteTarget | null; onClose: () => void }) {
  const hall = useHall();
  const [preview, setPreview] = useState<{ notes: number; guestDeletable: boolean } | null>(null);
  const [withGuest, setWithGuest] = useState(true);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const checkId = useId();
  const reasonId = useId();
  const id = target?.r.id ?? null;

  useEffect(() => {
    setPreview(null);
    setWithGuest(true);
    setReason("");
    setError(null);
    if (!id) return;
    let gone = false;
    void reservationDeletePreview(id).then((res) => {
      if (gone) return;
      try {
        setPreview(unwrapAction(res));
      } catch (e) {
        setError(errorText(e, "Не удалось проверить резерв"));
      }
    });
    return () => {
      gone = true;
    };
  }, [id]);

  if (!target) return null;
  const { r, tables } = target;
  const codes = tables.map((t) => t.code);
  const where = codes.length > 1 ? `столы ${codes.join(", ")}` : codes.length ? `стол ${codes[0]}` : "";
  const what = [`${r.guest?.name ? `${r.guest.name} ` : ""}на ${formatClock(r.startMin)}`, where].filter(Boolean).join(", ");
  const guestToo = !!preview?.guestDeletable && withGuest;
  const consequences: DialogConsequence[] = [
    { kind: "remove", text: "Резерв удалится совсем: его не будет в истории и статистике гостя" },
    ...(preview && preview.notes > 0 ? [{ kind: "remove" as const, text: "Заметки сотрудников к этому резерву", count: preview.notes }] : []),
    ...(r.guest && !guestToo ? [{ kind: "keep" as const, text: "Правки данных гостя, сделанные из резерва, останутся" }] : []),
    { kind: "info", text: "В журнале событий останется запись об удалении" },
  ];

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      const done = await hall.apply(await deleteReservation(r.id, r.revision, guestToo, reason.trim()));
      toast.success(done.guestDeleted ? "Резерв и гость удалены" : "Резерв удалён");
      onClose();
    } catch (e) {
      setError(errorText(e, "Не удалось удалить резерв"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Удалить резерв?"
      description={`Резерв ${what}.`}
      tone="destructive"
      confirmLabel="Удалить"
      pendingLabel="Удаляем…"
      busy={busy}
      confirmDisabled={preview === null || !reason.trim()}
      consequences={consequences}
      error={error}
      onConfirm={() => void confirm()}
    >
      <div className="space-y-2">
        <Label htmlFor={reasonId}>Причина</Label>
        <Textarea
          id={reasonId}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={500}
          rows={2}
          disabled={busy}
          placeholder="Например, записали дважды"
        />
        <p className="text-xs text-muted-foreground">Обязательна, останется в журнале событий</p>
      </div>
      {preview?.guestDeletable && (
        <label htmlFor={checkId} className="flex cursor-pointer items-start gap-3 text-sm">
          <Checkbox id={checkId} className="mt-0.5" checked={withGuest} disabled={busy} onCheckedChange={(v) => setWithGuest(v === true)} />
          <span>Удалить и гостя — его создал этот резерв, других визитов нет</span>
        </label>
      )}
    </ConfirmDialog>
  );
}
