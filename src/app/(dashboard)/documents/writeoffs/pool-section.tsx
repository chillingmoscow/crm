"use client";
import { useState } from "react";
import { toast } from "sonner";
import { DrawerSection } from "@/components/ui/drawer-blocks";
import { Field, type FieldControlProps } from "@/components/ui/field";
import { OptionSelect } from "@/components/ui/option-select";
import { formatRub } from "@/components/shared/money";
import type { WriteoffRow } from "@/lib/stock/writeoff-view";
import {
  writeoffChargeRubles,
  writeoffCounts,
  type WriteoffPoolAssignment,
} from "@/lib/stock/writeoff-pools";
import type { WriteoffKind } from "@/lib/stock/writeoffs";
import { sortEmployees } from "@/lib/people/employee-order";
import type { WriteoffData, WriteoffPoolTargets } from "./actions";

type Pool = WriteoffPoolAssignment["pool"];
export const poolNames: Record<Pool, string> = {
  shared: "Вся команда",
  department: "Подразделение",
  personal: "Один сотрудник",
  excluded: "Не удерживать",
};

/**
 * Состояние формы «Кто платит». Живёт в панели, а не в разделе: кнопки «Сохранить» и
 * «Вернуть автоматический» стоят в подвале (DS § «Боковая панель», тип Б: все действия —
 * в подвале).
 */
export function useWriteoffPoolForm(
  row: WriteoffRow,
  onAssign: (pool: Pool | null, key: string | null) => Promise<WriteoffPoolAssignment | null>,
) {
  const mark = row.assignment;
  const [pool, setPool] = useState<Pool | "">(mark?.pool ?? "");
  const [key, setKey] = useState(mark?.key ?? "");
  const [busy, setBusy] = useState<"save" | "clear" | null>(null);
  // Ошибка сохранения остаётся в панели (DS § «Боковая панель»), а не в тосте.
  const [error, setError] = useState<string | null>(null);
  const noKey = pool === "shared" || pool === "excluded";
  const complete =
    noKey || ((pool === "department" || pool === "personal") && !!key);
  const changed =
    pool !== (mark?.pool ?? "") || (key || null) !== (mark?.key ?? null);

  async function run(kind: "save" | "clear") {
    setBusy(kind);
    setError(null);
    try {
      if (kind === "clear") {
        // Снятый выбор база заменяет плательщиком по типу акта — если тип понятен.
        const next = await onAssign(null, null);
        setPool(next?.pool ?? "");
        setKey(next?.key ?? "");
        toast.success(next ? "Плательщик снова выбран автоматически" : "Плательщик снят");
      } else {
        await onAssign(pool as Pool, noKey ? null : key);
        toast.success("Плательщик сохранён");
      }
    } catch (e) {
      setError(
        e instanceof Error && e.message ? e.message : "Не удалось сохранить, кто платит",
      );
    } finally {
      setBusy(null);
    }
  }

  return {
    mark,
    pool,
    key,
    busy,
    error,
    changed,
    canSave: complete && changed && busy === null,
    choosePool: (next: Pool | "") => {
      setPool(next);
      setKey("");
    },
    setKey,
    save: () => run("save"),
    clear: () => run("clear"),
  };
}

export type WriteoffPoolForm = ReturnType<typeof useWriteoffPoolForm>;

/** Раздел «Кто платит» в карточке акта: кто выбран, почему и сколько удержим. */
export function PoolSection({
  row,
  data,
  canAssign,
  form,
}: {
  row: WriteoffRow;
  data: WriteoffData;
  canAssign: boolean;
  form: WriteoffPoolForm;
}) {
  const doc = row.native;
  if (!doc) return null;
  const { mark, pool, key, busy } = form;

  const counts = writeoffCounts(doc);
  const rubles = writeoffChargeRubles(doc.payload.kind, doc.payload.lines);
  // Одна строка под выбором: почему плательщик такой или чего не хватает.
  const problem =
    row.poolState !== "unassigned"
      ? null
      : row.pool === "Сумма не определена"
        ? "У части позиций в Quick Resto нет суммы, поэтому удержание за месяц не посчитать. Исправьте акт в Quick Resto или выберите «Не удерживать»"
        : mark
          ? "Подразделение в архиве. Выберите плательщика заново"
          : "По акту не понять, кто платит. Выберите сами: без этого удержание за месяц не посчитать";
  const reason = form.changed || problem
    ? null
    : !doc.payload.processed
      ? "Акт не проведён: в расчёт пойдёт после проведения"
      : doc.missing_at
        ? "Акта больше нет в Quick Resto, в расчёт он не идёт"
        : mark?.auto
          ? `Выбрано автоматически: ${autoReason(doc.payload.kind)}`
          : mark
            ? "Выбрано вручную"
            : null;
  const charged = counts && !!pool && pool !== "excluded" && !!rubles;

  return (
    <DrawerSection title="Кто платит">
      {canAssign ? (
        <PayerFields
          idPrefix="writeoff"
          label={null}
          targets={data.targets}
          pool={pool}
          payerKey={key}
          keepKey={mark?.key ?? null}
          disabled={busy !== null}
          onPoolChange={form.choosePool}
          onKeyChange={form.setKey}
        />
      ) : (
        <p className="break-words text-sm">{mark ? row.pool : "Не выбрано"}</p>
      )}
      {(problem || reason || charged) && (
        <div className="space-y-1 text-xs text-muted-foreground">
          {problem && <p className="text-amber-700 dark:text-amber-400">{problem}</p>}
          {reason && <p>{reason}</p>}
          {charged && (
            <p>
              Удержим {formatRub(rubles)}
              {row.total !== null && Math.abs(row.total - rubles) >= 0.005
                ? ": каждая позиция округляется вверх до рубля"
                : ""}
            </p>
          )}
        </div>
      )}
      {form.error && (
        <p role="alert" className="text-sm text-destructive">
          {form.error}
        </p>
      )}
    </DrawerSection>
  );
}

/** Почему плательщик выбран сам — словами типа акта (правило — миграция 531). */
function autoReason(kind: WriteoffKind): string {
  switch (kind) {
    case "business":
      return "акт за счёт заведения";
    case "personal":
      return "личное потребление сотрудник оплачивает сам";
    case "team":
      return "акт на всю команду";
    case "employee":
      return "акт на этого сотрудника";
    case "masters":
      return "акт на кальянных мастеров";
    default:
      return "по типу акта";
  }
}

/**
 * Поля «Плательщик» и, по выбору, «Подразделение» / «Сотрудник». Общие для карточки акта
 * журнала и карточки акта из Sheerly в очереди проведения. `keepKey` — текущий выбор:
 * подразделение в архиве и уволенный сотрудник остаются в списке, если выбраны.
 */
export function PayerFields({
  idPrefix,
  targets,
  pool,
  payerKey,
  keepKey,
  disabled,
  hint,
  label = "Плательщик",
  onPoolChange,
  onKeyChange,
}: {
  idPrefix: string;
  /** null — подпись уже сказана заголовком раздела, поле остаётся без неё. */
  label?: string | null;
  targets: WriteoffPoolTargets;
  pool: Pool | "";
  payerKey: string;
  keepKey: string | null;
  disabled: boolean;
  hint?: string;
  onPoolChange: (pool: Pool | "") => void;
  onKeyChange: (key: string) => void;
}) {
  const departments = targets.departments.filter((d) => !d.archived || d.id === keepKey);
  const employees = sortEmployees(targets.employees.filter((e) => e.active || e.id === keepKey));
  const payer = (control: FieldControlProps & { "aria-label"?: string }) => (
    <OptionSelect
      {...control}
      value={pool}
      disabled={disabled}
      placeholder="Выберите, кто платит"
      onValueChange={(v) => onPoolChange(v as Pool | "")}
      options={(Object.keys(poolNames) as Pool[]).map((p) => ({
        value: p,
        label: poolNames[p],
      }))}
    />
  );
  return (
    <div className="grid gap-4">
      {label === null ? (
        payer({ "aria-label": "Кто платит" })
      ) : (
        <Field id={`${idPrefix}-pool`} label={label} hint={hint}>
          {payer}
        </Field>
      )}
      {pool === "department" && (
        <Field id={`${idPrefix}-department`} label="Подразделение">
          {(control) => (
            <OptionSelect
              {...control}
              value={payerKey}
              disabled={disabled}
              placeholder="Выберите подразделение"
              onValueChange={onKeyChange}
              options={departments.map((d) => ({
                value: d.id,
                label: `${d.name}${d.archived ? " (в архиве)" : ""}`,
              }))}
            />
          )}
        </Field>
      )}
      {pool === "personal" && (
        <Field id={`${idPrefix}-employee`} label="Сотрудник">
          {(control) => (
            <OptionSelect
              {...control}
              value={payerKey}
              disabled={disabled}
              placeholder="Выберите сотрудника"
              onValueChange={onKeyChange}
              options={employees.map((e) => ({
                value: e.id,
                label: `${e.name}${e.active ? "" : " (не работает)"}`,
              }))}
            />
          )}
        </Field>
      )}
    </div>
  );
}
