"use client";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { DrawerSection } from "@/components/ui/drawer-blocks";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AmountInput } from "@/components/finance/amount-input";
import { useDiscardGuard } from "@/components/shared/discard-changes-dialog";
import { unwrapAction } from "@/lib/actions/result";
import {
  effectiveMetrics,
  metricHints,
  metricKeys,
  metricLabels,
  type MetricKey,
  type Metrics,
  type SalesDay,
} from "@/lib/sales/types";
import { adjustSales } from "../actions";
import { showMetric } from "./day-metrics";

const groups: { title: string; keys: MetricKey[] }[] = [
  { title: "Выручка", keys: ["turnover", "hookah", "bar"] },
  { title: "Чаевые и сбор", keys: ["tips", "service", "tips_total"] },
  { title: "Чеки и прочее", keys: ["checks", "staff_checks", "deposits", "parking", "taxi"] },
];
/** Бар и чаевые со сбором считаются из составляющих, пока их не исправили отдельно. */
const derived = new Set<MetricKey>(["bar", "tips_total"]);
const isCount = (k: MetricKey) => k === "checks";
const round = (v: number) => Math.round(v * 100) / 100;

/**
 * Панель «Исправить показатели»: поля смены, под исправленным — значение
 * Quick Resto и «Вернуть», обязательная причина. Сохраняется тем же
 * `adjustSales` с проверкой версии смены.
 */
export function AdjustDrawer({
  day,
  open,
  focus,
  onOpenChange,
  onSaved,
}: {
  day: SalesDay;
  open: boolean;
  /** Куда поставить курсор при открытии: показатели или заметка. */
  focus: "metrics" | "note";
  onOpenChange: (open: boolean) => void;
  onSaved: (day: SalesDay) => void;
}) {
  const original = effectiveMetrics(day);
  const [values, setValues] = useState<Metrics>(() => ({ ...original }));
  /** Показатели, у которых снимается ручное исправление. */
  const [resets, setResets] = useState<MetricKey[]>([]);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState(day.note);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);

  // Каждое открытие — с актуальных значений смены.
  useEffect(() => {
    if (!open) return;
    setValues({ ...effectiveMetrics(day) });
    setResets([]);
    setReason("");
    setNote(day.note);
    setError(null);
    setShowErrors(false);
    if (focus === "note")
      requestAnimationFrame(() => document.getElementById("sales-note")?.focus());
    // Только при открытии: правки поверх фоновых обновлений не сбрасываем.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const editable = (k: MetricKey) => !derived.has(k) || k in day.overrides;
  // Производные, которые не правят вручную, пересчитываются из формы.
  const shown: Metrics = { ...values };
  if (!editable("bar") || resets.includes("bar"))
    shown.bar =
      values.turnover === null || values.hookah === null ? null : round(values.turnover - values.hookah);
  if (!editable("tips_total") || resets.includes("tips_total"))
    shown.tips_total =
      values.tips === null || values.service === null ? null : round(values.tips + values.service);

  const changes: Partial<Metrics> = {};
  const empty: MetricKey[] = [];
  for (const k of metricKeys) {
    if (!editable(k)) continue;
    if (resets.includes(k)) changes[k] = null;
    else if (values[k] !== original[k]) {
      if (values[k] === null) empty.push(k);
      else changes[k] = values[k];
    }
  }
  const metricsChanged = Object.keys(changes).length > 0 || empty.length > 0;
  const dirty = metricsChanged || note !== day.note;
  const { guard, dialog } = useDiscardGuard(dirty, "Исправления показателей не сохранятся");
  // Смена перечитывается при открытии панели: пока правок нет, поля берут
  // свежие значения; начатые правки не трогаем.
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(() => {
    if (!open || dirtyRef.current) return;
    setValues({ ...effectiveMetrics(day) });
    setResets([]);
    setNote(day.note);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day.version]);
  const close = () => {
    if (!saving) guard(() => onOpenChange(false));
  };

  const reasonError =
    metricsChanged && reason.trim().length < 3
      ? "Напишите, почему меняете показатели, не короче 3 символов"
      : null;
  const checksError =
    values.checks !== null &&
    values.checks !== original.checks &&
    (!Number.isInteger(values.checks) || values.checks < 0)
      ? "Целое неотрицательное число"
      : null;

  const save = async () => {
    setError(null);
    setShowErrors(true);
    const invalid = empty[0]
      ? `metric-${empty[0]}`
      : checksError
        ? "metric-checks"
        : reasonError
          ? "sales-reason"
          : null;
    if (invalid) {
      requestAnimationFrame(() => document.getElementById(invalid)?.focus());
      return;
    }
    setSaving(true);
    try {
      const updated = unwrapAction(
        await adjustSales({
          id: day.id,
          version: day.version,
          changes,
          reason: metricsChanged ? reason.trim() : "Изменена заметка к смене",
          note,
        }),
      );
      onSaved(updated);
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось сохранить исправления");
    } finally {
      setSaving(false);
    }
  };

  const restore = (k: MetricKey) => {
    if (k in day.overrides) setResets((r) => [...r.filter((x) => x !== k), k]);
    setValues((v) => ({ ...v, [k]: day.calculated[k] ?? null }));
  };
  const change = (k: MetricKey, v: number | null) => {
    setResets((r) => r.filter((x) => x !== k));
    setValues((old) => ({ ...old, [k]: v }));
  };

  const field = (k: MetricKey) => {
    if (!editable(k))
      return (
        <div key={k} className="grid min-w-0 content-start gap-2">
          <span className="text-sm font-medium" data-tip={metricHints[k]}>
            {metricLabels[k]}
          </span>
          <p className="flex h-10 items-center text-sm tabular-nums text-muted-foreground">
            {showMetric(k, shown[k])} · считается само
          </p>
        </div>
      );
    const calculated = day.calculated[k] ?? null;
    const differs = resets.includes(k) ? false : values[k] !== calculated || k in day.overrides;
    const hint = differs ? (
      <>
        Quick Resto: {showMetric(k, calculated)} ·{" "}
        <button
          type="button"
          className="font-medium text-brand transition-colors hover:text-brand/80"
          onClick={() => restore(k)}
        >
          Вернуть
        </button>
      </>
    ) : resets.includes(k) ? (
      <>Вернётся значение Quick Resto</>
    ) : undefined;
    const fieldError =
      showErrors && empty.includes(k)
        ? "Укажите значение или верните исходное"
        : showErrors && k === "checks"
          ? checksError
          : null;
    return (
      <Field
        key={k}
        id={`metric-${k}`}
        label={<span data-tip={metricHints[k]}>{metricLabels[k]}</span>}
        hint={hint}
        error={fieldError}
      >
        {(control) =>
          isCount(k) ? (
            <Input
              {...control}
              inputMode="numeric"
              className="text-right tabular-nums"
              value={values[k] === null ? "" : String(values[k])}
              placeholder="Нет данных"
              onChange={(e) => {
                const raw = e.target.value.replace(/\s/g, "");
                change(k, raw === "" ? null : Number(raw));
              }}
            />
          ) : (
            <AmountInput
              id={control.id}
              aria-describedby={control["aria-describedby"]}
              aria-invalid={control["aria-invalid"]}
              allowNegative
              placeholder="Нет данных"
              value={values[k]}
              onChange={(v) => change(k, v)}
            />
          )
        }
      </Field>
    );
  };

  return (
    <>
      <EditDrawer
        open={open}
        onOpenChange={(next) => (next ? onOpenChange(true) : close())}
        title="Исправить показатели"
        description="Меняйте только то, что Quick Resto посчитал неверно. Исправления не теряются при обновлении смены"
        focusContentOnOpen={focus === "metrics"}
        footer={
          <>
            <Button variant="outline" disabled={saving} onClick={close}>
              Отмена
            </Button>
            <Button disabled={saving || !dirty} onClick={() => void save()}>
              {saving ? "Сохраняем…" : "Сохранить исправление"}
            </Button>
          </>
        }
      >
        {groups.map((g) => (
          <DrawerSection key={g.title} title={g.title}>
            <div className="grid gap-4 sm:grid-cols-2">{g.keys.map(field)}</div>
          </DrawerSection>
        ))}
        <DrawerSection title="Заметка к смене">
          <Field id="sales-note" label={<span className="sr-only">Заметка к смене</span>} className="gap-0">
            {(control) => (
              <Textarea
                {...control}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={5000}
                placeholder="Например, банкет во втором зале"
              />
            )}
          </Field>
        </DrawerSection>
        {metricsChanged && (
          <Field
            id="sales-reason"
            required
            label="Причина исправления"
            hint="Причина попадёт в «Историю» смены"
            error={showErrors ? reasonError : null}
          >
            {(control) => (
              <Textarea
                {...control}
                aria-required
                rows={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={1000}
                placeholder="Почему меняете показатели"
              />
            )}
          </Field>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </EditDrawer>
      {dialog}
    </>
  );
}
