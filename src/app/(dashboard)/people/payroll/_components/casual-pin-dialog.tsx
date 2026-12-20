"use client";

import { useState } from "react";
import { KeyRound } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogIcon,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { unwrapAction } from "@/lib/actions/result";
import { cn } from "@/lib/utils";
import { generateStaffPin } from "../../staff/actions";
import { updateCasualPin } from "../../staff/casual-actions";

/**
 * ПИН подменного: тот же, что у него в кассе Quick Resto, им же он отмечает приход на рабочей
 * станции. «Сгенерировать» подбирает свободный в заведении и в кассе; сохранённый ПИН в кассе
 * меняют вручную. Отказ базы («Этот ПИН уже занят в заведении», «ПИН — 4 цифры») — как есть.
 */
export function CasualPinDialog({
  open,
  onOpenChange,
  employeeId,
  employeeName,
  venueId,
  pin,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  employeeId: string;
  employeeName: string;
  venueId: string;
  pin: string | null;
  onSaved: () => Promise<void>;
}) {
  const [value, setValue] = useState(pin ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);
  const trimmed = value.trim();
  const busy = saving || generating;

  const generate = async () => {
    setGenerating(true);
    setError(null);
    try {
      setValue(unwrapAction(await generateStaffPin(venueId)));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось подобрать ПИН. Попробуйте ещё раз");
    } finally {
      setGenerating(false);
    }
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!/^\d{4}$/.test(trimmed)) {
      setError("ПИН — 4 цифры");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      unwrapAction(await updateCasualPin({ employeeId, pin: trimmed, expectedPin: pin }));
      toast.success("ПИН сохранён. Поменяйте его и в кассе Quick Resto");
      onOpenChange(false);
      await onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось сохранить ПИН");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent>
        <form onSubmit={save} className="grid gap-4">
          <DialogHeader>
            <DialogIcon tone="default" icon={KeyRound} />
            <DialogTitle>Изменить ПИН</DialogTitle>
            <DialogDescription>{employeeName}</DialogDescription>
          </DialogHeader>
          <Field
            id="casual_pin"
            label="ПИН"
            hint="ПИН кассы и рабочей станции — меняйте в обоих"
            error={error}
          >
            {(control) => (
              <div className="flex gap-2">
                <Input
                  {...control}
                  value={value}
                  onChange={(e) => {
                    setValue(e.target.value);
                    setError(null);
                  }}
                  placeholder="Не задан"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={4}
                  disabled={busy}
                  className={cn("min-w-0 flex-1", value && "font-mono tabular-nums")}
                />
                <Button type="button" variant="outline" disabled={busy} onClick={generate}>
                  {generating ? "Подбираем…" : "Сгенерировать"}
                </Button>
              </div>
            )}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
              Отмена
            </Button>
            <Button type="submit" disabled={busy || trimmed === "" || trimmed === (pin ?? "")}>
              {saving ? "Сохраняем…" : "Сохранить"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
