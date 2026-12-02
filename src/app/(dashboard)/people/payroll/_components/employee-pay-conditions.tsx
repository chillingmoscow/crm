"use client";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { DatePicker } from "@/components/ui/date-picker";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import type { PayrollData, PayEmployee } from "@/lib/payroll/types";
import { assignPayrollPosition } from "../actions";
import { unwrapAction } from "@/lib/actions/result";
import { PayrollDetailDialog } from "./payroll-detail-dialog";
import form from "@/app/(dashboard)/people/payroll/_components/payroll-payment-form.module.css";

export type ConditionMode = "model";

/**
 * Правка условия оплаты сотрудника: должность
 * (только у сотрудника без карточки; с карточкой должность
 * меняется в ней, иначе получились бы две разные должности).
 */
export function EmployeeConditionDrawer({ open = true, data, employee, month, mode, onClose, onChange }: {
  /** Открыта ли панель. Её держат смонтированной, пока она уезжает (docs/motion.md). */
  open?: boolean;
  data: PayrollData;
  employee: PayEmployee;
  month: string;
  mode: ConditionMode | null;
  onClose: () => void;
  onChange: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [model, setModel] = useState(employee.role_id ?? "");
  const [from, setFrom] = useState(month);
  const valid = Boolean(model && from);
  const save = async () => {
    setBusy(true);
    try {
      if (mode === "model") unwrapAction(await assignPayrollPosition(employee.id, model, from));
      await onChange();
      onClose();
      toast.success("Условия сохранены");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось сохранить");
    } finally {
      setBusy(false);
    }
  };
  return (
    <PayrollDetailDialog
      open={open && Boolean(mode)}
      onOpenChange={(open) => { if (!open && !busy) onClose(); }}
      title="Должность"
      description={employee.name}
      footer={<>
        <Button variant="outline" disabled={busy} onClick={onClose}>Отмена</Button>
        <Button disabled={busy || !valid} onClick={() => void save()}>{busy ? "Сохраняем…" : "Сохранить"}</Button>
      </>}
    >
      <div className={form.form}>
        {mode === "model" && <>
          <div className="space-y-2">
            <Label>Должность</Label>
            <Select value={model} onValueChange={setModel} disabled={busy}>
              <SelectTrigger><SelectValue placeholder="Выберите должность" /></SelectTrigger>
              <SelectContent>
                {(data.roles ?? [])
                  .filter((r) => data.models.some((m) => m.role_id === r.id && m.is_role_default && !m.archived))
                  .map((r) => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2"><Label htmlFor="employee-model-from">Действует с</Label><DatePicker id="employee-model-from" value={from} onChange={setFrom} clearable={false} disabled={busy} /></div>
        </>}
      </div>
    </PayrollDetailDialog>
  );
}
