"use client";

import { useState } from "react";
import { X } from "lucide-react";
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
 * Состояние дополнительных номеров. Своей кнопки сохранения у них нет: карточка
 * сохраняет их общей полосой вместе с остальными полями. Пишутся отдельной
 * командой — номера принадлежат аккаунту, а не профилю человека.
 */
export function useExtraPhones(userId: string, initial: ExtraPhone[]) {
  const [saved, setSaved] = useState(initial);
  const [rows, setRows] = useState(initial);
  const clean = rows.map((r) => ({ phone: r.phone.trim(), label: r.label.trim() })).filter((r) => r.phone || r.label);
  return {
    rows,
    setRows,
    dirty: JSON.stringify(clean) !== JSON.stringify(saved),
    canAdd: rows.length < MAX,
    add: () => setRows((r) => [...r, { phone: "", label: "" }]),
    reset: () => setRows(saved),
    /** Текст ошибки, если какой-то номер пуст или набран не полностью. */
    problem: clean.some((r) => !r.phone || !isPhoneComplete(r.phone)) ? PHONE_INCOMPLETE : null,
    async save(): Promise<boolean> {
      try {
        unwrapAction(await saveStaffExtraPhones(userId, clean));
        setSaved(clean);
        setRows(clean);
        return true;
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Не удалось сохранить номера");
        return false;
      }
    },
  };
}

/** Строки дополнительных номеров с пометкой, для чего номер. Основной — строкой выше. */
export function ExtraPhoneRows({
  phones,
  canEdit,
}: {
  phones: ReturnType<typeof useExtraPhones>;
  canEdit: boolean;
}) {
  const { rows, setRows } = phones;
  return rows.map((row, i) => (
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
  ));
}
