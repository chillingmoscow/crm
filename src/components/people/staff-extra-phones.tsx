"use client";

import { useState, useTransition } from "react";
import { Plus, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PhoneInput } from "@/components/ui/phone-input";
import { unwrapAction } from "@/lib/actions/result";
import { isPhoneComplete, PHONE_INCOMPLETE } from "@/lib/format/phone";
import { saveStaffExtraPhones } from "@/app/(dashboard)/people/staff/extra-phones-actions";

export type ExtraPhone = { phone: string; label: string };

const MAX = 10;

/** Колонки строки телефона: номер, пометка, место под крестик. Общие с основным номером. */
export const PHONE_ROW = "grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.5rem]";

/**
 * Дополнительные номера сотрудника с пометкой, для чего номер («для звонков», «Telegram»).
 * Основной телефон — строкой выше. Сохраняется своей кнопкой, не полосой карточки:
 * номера принадлежат аккаунту, а не профилю человека.
 */
export function StaffExtraPhones({ userId, initial, canEdit }: { userId: string; initial: ExtraPhone[]; canEdit: boolean }) {
  const [saved, setSaved] = useState(initial);
  const [rows, setRows] = useState(initial);
  const [pending, start] = useTransition();
  const clean = rows.map((r) => ({ phone: r.phone.trim(), label: r.label.trim() })).filter((r) => r.phone || r.label);
  const dirty = JSON.stringify(clean) !== JSON.stringify(saved);
  const invalid = clean.some((r) => !r.phone || !isPhoneComplete(r.phone));

  if (!canEdit && !saved.length) return null;

  const save = () =>
    start(async () => {
      try {
        unwrapAction(await saveStaffExtraPhones(userId, clean));
        setSaved(clean);
        setRows(clean);
        toast.success("Номера сохранены");
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Не удалось сохранить номера");
      }
    });

  return (
    <div className="space-y-2">
      {rows.map((row, i) => (
        <div key={i} className={PHONE_ROW}>
          <PhoneInput
            aria-label="Дополнительный номер"
            international
            keepIncomplete
            value={row.phone}
            readOnly={!canEdit}
            className={!canEdit ? "bg-muted/50" : ""}
            onChange={(phone) => setRows((r) => r.map((x, j) => (j === i ? { ...x, phone } : x)))}
          />
          <Input
            aria-label="Для чего номер"
            placeholder="Для чего: звонки, Telegram, WhatsApp…"
            maxLength={100}
            value={row.label}
            readOnly={!canEdit}
            onChange={(e) => setRows((r) => r.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
          />
          {canEdit ? (
            <Button type="button" variant="ghost" size="icon" aria-label="Убрать номер" onClick={() => setRows((r) => r.filter((_, j) => j !== i))}>
              <X className="h-4 w-4" />
            </Button>
          ) : null}
        </div>
      ))}
      {canEdit ? (
        <div className="flex items-center gap-2">
          {rows.length < MAX ? (
            <Button type="button" variant="outline" size="sm" onClick={() => setRows((r) => [...r, { phone: "", label: "" }])}>
              <Plus className="mr-1 h-3.5 w-3.5" />
              Добавить номер
            </Button>
          ) : null}
          {dirty ? (
            <Button type="button" size="sm" disabled={pending || invalid} onClick={save}>
              {pending ? "Сохраняем…" : "Сохранить номера"}
            </Button>
          ) : null}
          {dirty && invalid ? <span className="text-xs text-destructive">{PHONE_INCOMPLETE}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
