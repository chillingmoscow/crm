"use client";
import { useState } from "react";
import { toast } from "sonner";
import { DrawerSection } from "@/components/ui/drawer-blocks";
import { Field } from "@/components/ui/field";
import { OptionSelect } from "@/components/ui/option-select";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatRub } from "@/components/shared/money";
import type { WriteoffRow } from "@/lib/stock/writeoff-view";
import {
  writeoffChargeRubles,
  writeoffCounts,
  type WriteoffPoolAssignment,
} from "@/lib/stock/writeoff-pools";
import type { WriteoffPoolSuggestion } from "@/lib/stock/writeoff-pool-suggestion";
import type { WriteoffData, WriteoffPoolTargets } from "./actions";

type Pool = WriteoffPoolAssignment["pool"];
export const poolNames: Record<Pool, string> = {
  shared: "Вся команда",
  department: "Подразделение",
  personal: "Один сотрудник",
  excluded: "Не удерживать",
};

/**
 * Состояние формы «Кто платит». Живёт в панели, а не в разделе: кнопки
 * «Сохранить» и «Снять разнесение» стоят в подвале панели (DS § «Боковая
 * панель», тип Б: все действия — в подвале).
 *
 * `suggestion` — подсказка по типу акта в Quick Resto: подставляется в форму,
 * только если у акта ещё нет пометки, и сохраняется лишь по «Сохранить».
 */
export function useWriteoffPoolForm(
  row: WriteoffRow,
  onAssign: (pool: Pool | null, key: string | null) => Promise<void>,
  suggestion: WriteoffPoolSuggestion | null = null,
) {
  const mark = row.assignment;
  const start = mark ? null : suggestion;
  const [pool, setPool] = useState<Pool | "">(mark?.pool ?? start?.pool ?? "");
  const [key, setKey] = useState(mark?.key ?? start?.key ?? "");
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
        await onAssign(null, null);
        setPool("");
        setKey("");
      } else {
        await onAssign(pool as Pool, noKey ? null : key);
      }
      toast.success(kind === "clear" ? "Разнесение снято" : "Акт разнесён");
    } catch (e) {
      setError(
        e instanceof Error && e.message
          ? e.message
          : kind === "clear"
            ? "Не удалось снять разнесение"
            : "Не удалось сохранить разнесение",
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
    // Подпись «подставлено» видна, пока в форме именно подсказка и она не сохранена.
    suggested:
      !mark &&
      !!start &&
      pool === start.pool &&
      (key || null) === (start.key ?? null),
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

/** Раздел «Кто платит» в карточке акта: видно, разнесён ли акт, и можно выбрать плательщика. */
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
  const zero = counts && rubles === 0;

  return (
    <DrawerSection
      title="Кто платит"
      actions={
        row.poolState === "unassigned" && (
          <StatusBadge tone="warning">{row.pool}</StatusBadge>
        )
      }
    >
      <div className="space-y-1">
        <p className="break-words text-sm">
          {mark ? (
            row.pool
          ) : zero ? (
            <span className="text-muted-foreground">
              Сумма акта 0 ₽: разносить его не нужно, месяц он не блокирует.
            </span>
          ) : counts ? (
            <span className="text-muted-foreground">
              Пока не выбрано. Пока акт не разнесён, месяц не посчитан.
            </span>
          ) : (
            <span className="text-muted-foreground">
              {doc.payload.processed
                ? "Акт пропал из источника и в расчёт не идёт."
                : "Черновик в расчёт не идёт, пока его не проведут."}
            </span>
          )}
        </p>
        {mark && !counts && (
          <p className="text-xs text-muted-foreground">
            {doc.payload.processed
              ? "Акт пропал из источника и в расчёт не идёт. Разнесение сохранилось: если акт вернётся, оно применится."
              : "Черновик в расчёт не идёт, пока его не проведут. Выбор сохранится."}
          </p>
        )}
        {counts && row.poolState === "unassigned" && mark ? (
          <p className="text-xs text-amber-700 dark:text-amber-400">
            {row.pool === "Сумма не определена"
              ? "У части позиций в Quick Resto нет суммы, поэтому акт не попадает в расчёт месяца. Исправьте акт в Quick Resto или выберите «Не удерживать»."
              : "Подразделение в архиве, расчёт месяца его не учитывает. Выберите плательщика заново."}
          </p>
        ) : null}
        {rubles !== null && counts && mark?.pool !== "excluded" && (
          <p className="text-xs text-muted-foreground">
            К разнесению: {formatRub(rubles, { fraction: "auto" })}. Каждая
            позиция округлена отдельно.
          </p>
        )}
      </div>
      {canAssign ? (
        <PayerFields
          idPrefix="writeoff"
          targets={data.targets}
          pool={pool}
          payerKey={key}
          keepKey={mark?.key ?? null}
          disabled={busy !== null}
          onPoolChange={form.choosePool}
          onKeyChange={form.setKey}
          hint={
            form.suggested
              ? doc.payload.kind === "personal"
                ? "Подставлено по типу акта в Quick Resto: личное потребление сотрудник оплачивает сам. Проверьте и сохраните."
                : "Подставлено по типу акта в Quick Resto. Проверьте и сохраните."
              : doc.payload.kind === "personal" && !mark
                ? "Личное потребление сотрудник оплачивает сам, это не удержание. Обычно выбирают «Не удерживать»."
                : undefined
          }
        />
      ) : (
        <p className="text-xs text-muted-foreground">
          Разносить акты может сотрудник с отдельным правом. Если нужно,
          обратитесь к владельцу аккаунта.
        </p>
      )}
      {form.error && (
        <p role="alert" className="text-sm text-destructive">
          {form.error}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Акт разносится целиком: разделить его по позициям нельзя.
      </p>
    </DrawerSection>
  );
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
  onPoolChange,
  onKeyChange,
}: {
  idPrefix: string;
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
  const employees = targets.employees.filter((e) => e.active || e.id === keepKey);
  return (
    <div className="grid gap-4">
      <Field id={`${idPrefix}-pool`} label="Плательщик" hint={hint}>
        {(control) => (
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
        )}
      </Field>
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
