"use client";

import { useState, useTransition } from "react";
import { Plus, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { unwrapAction } from "@/lib/actions/result";
import { saveStaffExtraPhones } from "@/app/(dashboard)/people/staff/extra-phones-actions";

export type ExtraPhone = { phone: string; label: string };

const MAX = 10;

/**
 * Дополнительные номера сотрудника с пометкой, для чего номер («для звонков», «Telegram»).
 * Основной телефон — в поле выше. Сохраняется своей кнопкой, не полосой карточки:
 * номера принадлежат аккаунту, а не профилю человека.
 */
export function StaffExtraPhones({ userId, initial, canEdit }: { userId: string; initial: ExtraPhone[]; canEdit: boolean }) {
  const [saved, setSaved] = useState(initial);
  const [rows, setRows] = useState(initial);
  const [pending, start] = useTransition();
  const clean = rows.map((r) => ({ phone: r.phone.trim(), label: r.label.trim() })).filter((r) => r.phone || r.label);
  const dirty = JSON.stringify(clean) !== JSON.stringify(saved);
  const invalid = clean.some((r) => r.phone.replace(/\D/g, "").length < 5);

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
    <div className="space-y-2 sm:col-span-2">
      <Label className="text-[13px] font-medium">Дополнительные номера</Label>
      {rows.map((row, i) => (
        <div key={i} className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto]">
          <Input
            aria-label="Номер телефона"
            inputMode="tel"
            placeholder="+7 900 000-00-00"
            maxLength={32}
            value={row.phone}
            readOnly={!canEdit}
            onChange={(e) => setRows((r) => r.map((x, j) => (j === i ? { ...x, phone: e.target.value } : x)))}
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
          {dirty && invalid ? <span className="text-xs text-destructive">В номере должно быть не меньше 5 цифр</span> : null}
        </div>
      ) : null}
    </div>
  );
}
