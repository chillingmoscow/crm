"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { DrawerSection } from "@/components/ui/drawer-blocks";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AmountInput } from "@/components/finance/amount-input";
import { isAmountInvalid } from "@/lib/format/amount-expression";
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
import { quickRestoValue, showMetric } from "./day-metrics";

const groups: { title: string; keys: MetricKey[] }[] = [
  { title: "Выручка", keys: ["turnover", "hookah", "bar"] },
  { title: "Чаевые и сбор", keys: ["tips", "service", "tips_total"] },
  { title: "Чеки и прочее", keys: ["checks", "staff_checks", "deposits", "parking", "taxi"] },
];
/** Бар и чаевые со сбором считаются из составляющих, пока их не исправили отдельно (их тоже можно исправить). */
const derived = new Set<MetricKey>(["bar", "tips_total"]);
const isCount = (k: MetricKey) => k === "checks";
/** Сумма есть и прочиталась: из «1200+» бар и чаевые не считаем. */
const hasAmount = (v: number | null): v is number => v !== null && !isAmountInvalid(v);
const round = (v: number) => Math.round(v * 100) / 100;
const without = (m: Partial<Metrics>, k: MetricKey) => {
  const next = { ...m };
  delete next[k];
  return next;
};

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
  /**
   * Только поля, которые правили в панели. Остальные берутся из смены как
   * есть и сами обновляются, если смена перечиталась, пока панель открыта:
   * в сохранение уходят только тронутые поля.
   */
  const [edits, setEdits] = useState<Partial<Metrics>>({});
  /** Значение смены в момент правки поля — чтобы заметить, что источник его изменил. */
  const [bases, setBases] = useState<Partial<Metrics>>({});
  /** Показатели, у которых снимается ручное исправление. */
  const [resets, setResets] = useState<MetricKey[]>([]);
  const [reason, setReason] = useState("");
  /** `null` — заметку не трогали; `base` — какой она была в момент правки. */
  const [noteEdit, setNoteEdit] = useState<{ value: string; base: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);

  // Каждое открытие — с чистого листа.
  useEffect(() => {
    if (!open) return;
    setEdits({});
    setBases({});
    setResets([]);
    setReason("");
    setNoteEdit(null);
    setError(null);
    setShowErrors(false);
    if (focus === "note")
      requestAnimationFrame(() => document.getElementById("sales-note")?.focus());
    // Только при открытии.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const note = noteEdit?.value ?? day.note;
  const values: Metrics = { ...original };
  for (const k of metricKeys) {
    if (k in edits) values[k] = edits[k] ?? null;
    else if (resets.includes(k)) values[k] = quickRestoValue(day, k);
  }
  // Бар и чаевые со сбором, пока их не правят отдельно, считаются из полей формы.
  const follows = (k: MetricKey) =>
    derived.has(k) && !(k in edits) && (!(k in day.overrides) || resets.includes(k));
  if (follows("bar"))
    values.bar =
      !hasAmount(values.turnover) || !hasAmount(values.hookah) ? null : round(values.turnover - values.hookah);
  if (follows("tips_total"))
    values.tips_total =
      !hasAmount(values.tips) || !hasAmount(values.service) ? null : round(values.tips + values.service);

  const changes: Partial<Metrics> = {};
  const empty: MetricKey[] = [];
  for (const k of metricKeys) {
    if (resets.includes(k)) changes[k] = null;
    else if (k in edits) {
      if (edits[k] === null) empty.push(k);
      else if (edits[k] !== original[k]) changes[k] = edits[k];
    }
  }
  // Незаконченный расчёт или не число в сумме: причину пишет само поле.
  const unread = metricKeys.filter((k) => !isCount(k) && isAmountInvalid(edits[k]));
  // Тронутые поля, которые Quick Resto изменил, пока панель была открыта.
  const stale = metricKeys.filter((k) => k in edits && bases[k] !== original[k]);
  const noteStale = noteEdit !== null && noteEdit.base !== day.note;
  const metricsChanged = Object.keys(changes).length > 0 || empty.length > 0;
  const dirty = metricsChanged || note !== day.note;
  const { guard, dialog } = useDiscardGuard(dirty, "Исправления показателей не сохранятся");
  const close = () => {
    if (!saving) guard(() => onOpenChange(false));
  };

  const reasonError =
    metricsChanged && reason.trim().length < 3
      ? "Напишите, почему меняете показатели, не короче 3 символов"
      : null;
  const checksError =
    "checks" in edits &&
    values.checks !== null &&
    (!Number.isInteger(values.checks) || values.checks < 0)
      ? "Целое неотрицательное число"
      : null;
  const staleError =
    stale.length || noteStale
      ? `Смена обновилась из Quick Resto, пока панель была открыта: ${[
          ...stale.map((k) => metricLabels[k].toLowerCase()),
          ...(noteStale ? ["заметка"] : []),
        ].join(", ")}. Проверьте значения и введите их ещё раз или верните`
      : null;

  const save = async () => {
    setError(null);
    setShowErrors(true);
    const invalid = empty[0]
      ? `metric-${empty[0]}`
      : unread[0]
        ? `metric-${unread[0]}`
        : checksError
          ? "metric-checks"
          : stale[0]
            ? `metric-${stale[0]}`
            : noteStale
              ? "sales-note"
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
    setEdits((old) => without(old, k));
    setBases((old) => without(old, k));
    if (k in day.overrides) setResets((r) => [...r.filter((x) => x !== k), k]);
  };
  const change = (k: MetricKey, v: number | null) => {
    setResets((r) => r.filter((x) => x !== k));
    setEdits((old) => ({ ...old, [k]: v }));
    // Новая правка подтверждает текущее значение смены как базу.
    setBases((old) => ({ ...old, [k]: original[k] }));
  };

  const field = (k: MetricKey) => {
    const calculated = quickRestoValue(day, k);
    const isStale = stale.includes(k);
    const hint = isStale ? (
      <span className="text-amber-700 dark:text-amber-400">
        Смена обновилась: сейчас {showMetric(k, original[k])} ·{" "}
        <button
          type="button"
          className="font-medium text-brand transition-colors hover:text-brand/80"
          onClick={() => restore(k)}
        >
          Вернуть
        </button>
      </span>
    ) : follows(k) ? (
      <>{k === "bar" ? "Оборот минус кальяны" : "Чаевые плюс сервисный сбор"}, считается само</>
    ) : resets.includes(k) ? (
      <>Вернётся значение Quick Resto</>
    ) : (k in edits && values[k] !== calculated) || k in day.overrides ? (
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
                onChange={(e) => {
                  const value = e.target.value;
                  // Новая правка подтверждает текущую заметку смены как базу.
                  setNoteEdit({ value, base: day.note });
                }}
                maxLength={5000}
                placeholder="Например, банкет во втором зале"
              />
            )}
          </Field>
        </DrawerSection>
        {staleError && (
          <p role="alert" className="text-sm text-amber-700 dark:text-amber-400">
            {staleError}
          </p>
        )}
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
