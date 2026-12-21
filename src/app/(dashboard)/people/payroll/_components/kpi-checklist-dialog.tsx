"use client";
import { useMemo, useState } from "react";
import { Loader2, Pencil, RotateCcw, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { StatusBadge } from "@/components/ui/status-badge";
import { Money, formatRub } from "@/components/shared/money";
import { unwrapAction } from "@/lib/actions/result";
import { hasTwoDecimals, kpiItemAmount, KPI_OVERRIDE_FACTOR, kpiResult, KPI_MAX_COUNT, parseKpiOverrides, type KpiAnswers, type KpiItem, type KpiLine, type KpiOverride, type KpiOverrides, type KpiPositions } from "@/lib/payroll/kpi";
import type { KpiMonthPerson, KpiMonthView } from "@/lib/payroll/kpi-month";
import { transferMonthLabel } from "@/lib/payroll/transfer-reason";
import { saveKpiReview } from "../kpi-actions";
import { PayrollDetailDialog } from "./payroll-detail-dialog";

const dayLabel = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("ru-RU", { day: "numeric", month: "long", timeZone: "UTC" });

function inventoryHint(view: KpiMonthView): string {
  if (!view.inventory.length) return `Актов инвентаризации за ${transferMonthLabel(view.month)} нет`;
  const acts = (n: number) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? "акт" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? "акта" : "актов"}`;
  const text = view.inventory.map((d) => `${dayLabel(d.date)} (${acts(d.count)})`).join(", ");
  return view.inventory.some((d) => d.beforeDeadline) ? `Проведено ${text}` : `Проведено ${text} — позже 20-го`;
}

const dateTime = (iso: string) => new Date(iso).toLocaleString("ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });

/** Пометка «изменено вручную»: что и от чего; кто и когда — для сохранённого значения. */
function manualNote(item: KpiItem, o: KpiOverride | undefined, person: KpiMonthPerson) {
  if (!o) return null;
  const saved = person.review?.overrides[item.id];
  const same = saved && saved.amount === o.amount && saved.counted === o.counted;
  const who = same && saved.by ? person.review?.overrideAuthors[saved.by] : null;
  const parts = [
    o.amount !== undefined ? `сумма изменена вручную (по условиям ${formatRub(kpiItemAmount(item))}${item.type === "each" ? " за каждую" : ""})` : null,
    o.counted !== undefined ? (o.counted ? "план засчитан вручную" : "план не засчитан вручную") : null,
  ].filter(Boolean).join("; ");
  const by = same && saved.at ? ` · ${who ? `${who}, ` : ""}${dateTime(saved.at)}` : "";
  return <p className="text-[13px] text-amber-700 dark:text-amber-400">{parts.charAt(0).toUpperCase() + parts.slice(1)}{by}</p>;
}

type PlanMode = "auto" | "yes" | "no";
const PLAN_MODES: { value: PlanMode; label: string }[] = [
  { value: "auto", label: "Авто" },
  { value: "yes", label: "Засчитать" },
  { value: "no", label: "Не засчитывать" },
];
const planMode = (o: KpiOverride | undefined): PlanMode => (o?.counted === true ? "yes" : o?.counted === false ? "no" : "auto");

/** Сумма пункта: по условиям или своя на этот месяц; правится на месте. */
function AmountEditor({ item, value, disabled, onChange }: {
  item: KpiItem;
  value: number | undefined;
  disabled: boolean;
  onChange: (amount: number | undefined) => void;
}) {
  const base = kpiItemAmount(item);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const shown = value ?? base;
  const parsed = text.trim() === "" ? Number.NaN : Number(text.replace(",", "."));
  const invalid = !Number.isFinite(parsed) || parsed < 0 || parsed > KPI_OVERRIDE_FACTOR * base || !hasTwoDecimals(parsed);
  const commit = () => {
    if (invalid) return;
    onChange(parsed === base ? undefined : parsed);
    setEditing(false);
  };
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {editing ? (
        <>
          <Input
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            autoFocus
            aria-label={`${item.label}: сумма`}
            aria-invalid={invalid || undefined}
            className="h-8 w-28 text-base sm:text-sm"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); commit(); }
              if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setEditing(false); }
            }}
          />
          <Button type="button" size="sm" variant="outline" disabled={invalid} onClick={commit}>Готово</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>Отмена</Button>
        </>
      ) : (
        <>
          <span className={value !== undefined ? "font-medium text-foreground" : undefined}>
            {formatRub(shown)}{item.type === "each" ? " за каждую" : ""}
          </span>
          {!disabled && (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-6"
              aria-label={`Изменить сумму: ${item.label}`}
              onClick={() => { setText(String(shown)); setEditing(true); }}
            >
              <Pencil className="size-3.5" />
            </Button>
          )}
          {value !== undefined && !disabled && (
            <Button type="button" size="icon" variant="ghost" className="size-6" aria-label={`Вернуть сумму из условий: ${item.label}`} onClick={() => onChange(undefined)}>
              <RotateCcw className="size-3.5" />
            </Button>
          )}
        </>
      )}
    </span>
  );
}

/** Названия сезонных позиций: по ним потом смотрят, как они продавались. */
function PositionsEditor({ item, names, disabled, onChange }: {
  item: KpiItem;
  names: string[];
  disabled: boolean;
  onChange: (names: string[]) => void;
}) {
  const [text, setText] = useState("");
  const add = () => {
    const name = text.trim().replace(/\s+/g, " ");
    if (!name || name.length > 80 || names.length >= KPI_MAX_COUNT) return;
    if (!names.some((n) => n.toLowerCase() === name.toLowerCase())) onChange([...names, name]);
    setText("");
  };
  if (disabled && names.length === 0) return null;
  return (
    <div className="w-full space-y-2">
      {names.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Добавленные позиции">
          {names.map((n) => (
            <li key={n} className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-1 text-[13px]">
              {n}
              {!disabled && (
                <button type="button" aria-label={`Убрать позицию «${n}»`} className="text-muted-foreground hover:text-foreground" onClick={() => onChange(names.filter((x) => x !== n))}>
                  <X className="size-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!disabled && (
        <div className="flex items-center gap-2">
          <Input
            value={text}
            maxLength={80}
            aria-label={`${item.label}: название позиции`}
            placeholder="Название позиции из меню"
            className="text-base sm:text-sm"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
          />
          <Button type="button" variant="outline" onClick={add} disabled={!text.trim()}>Добавить</Button>
        </div>
      )}
    </div>
  );
}

/** Чек-лист итогов KPI за месяц: живой итог, сохранение одной надбавкой. */
export function KpiChecklistDialog({ open, onOpenChange, view, person, onSaved }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  view: KpiMonthView;
  person: KpiMonthPerson;
  onSaved: (next: KpiMonthView) => void;
}) {
  const [answers, setAnswers] = useState<KpiAnswers>(() => person.review?.answers ?? {});
  // Ручные значения этого сотрудника и месяца: своя сумма пункта, решение по плану.
  const [positions, setPositions] = useState<KpiPositions>(() => person.review?.positions ?? {});
  const [overrides, setOverrides] = useState<KpiOverrides>(() => person.review?.overrides ?? {});
  const patchOverride = (id: string, patch: Partial<KpiOverride>) =>
    setOverrides((prev) => {
      const next: KpiOverride = { ...prev[id], ...patch };
      if ("amount" in patch && patch.amount === undefined) delete next.amount;
      if ("counted" in patch && patch.counted === undefined) delete next.counted;
      const { [id]: _drop, ...rest } = prev;
      void _drop;
      return next.amount === undefined && next.counted === undefined ? rest : { ...rest, [id]: next };
    });
  // Ключ запроса — один на открытие: двойной клик не создаст вторую надбавку.
  const [requestKey] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const result = useMemo((): { lines: KpiLine[]; total: number; error: string | null } => {
    try {
      parseKpiOverrides(person.items, overrides);
      return { ...kpiResult(person.items, answers, view.plan, overrides), error: null };
    } catch (e) {
      return { lines: [], total: 0, error: e instanceof Error ? e.message : "Проверьте ответы" };
    }
  }, [person.items, answers, view.plan, overrides]);
  const blocked = view.blocked;
  const readOnly = !view.canSave || Boolean(blocked);
  const line = (id: string) => result.lines.find((l) => l.id === id);
  const inventoryItem = person.items.find((i) => i.type === "done" && /инвентар/i.test(i.label));

  const save = async () => {
    if (result.error) return toast.error(result.error);
    setBusy(true);
    try {
      const next = unwrapAction(await saveKpiReview({
        employeeId: person.employeeId,
        month: view.month.slice(0, 7),
        termsId: person.termsId,
        answers,
        positions,
        overrides: Object.fromEntries(Object.entries(overrides).map(([id, o]) => [id, { amount: o.amount, counted: o.counted }])),
        requestKey,
        expectedSavedAt: person.review?.savedAt ?? null,
      }));
      toast.success(result.total > 0 ? `Итоги KPI сохранены: ${formatRub(result.total)}` : "Итоги KPI сохранены без премии");
      onSaved(next);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось сохранить итоги KPI");
    } finally {
      setBusy(false);
    }
  };

  return (
    <PayrollDetailDialog
      open={open}
      onOpenChange={(v) => { if (!busy) onOpenChange(v); }}
      title={`Итоги KPI за ${transferMonthLabel(view.month)}`}
      description={`Отметьте, что выполнено. Сумму пункта и зачёт плана можно изменить вручную. Итог уйдёт надбавкой ${person.note ? "в следующую выплату" : "во вторую выплату"}`}
      employee={{ name: person.name, role: person.since ? `${person.roleName} с ${dayLabel(person.since)}` : person.roleName, avatarUrl: person.avatarUrl }}
      amount={<Money value={result.total} />}
      amountLabel="Итог KPI"
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Отмена</Button>
          {!readOnly && (
            <Button onClick={save} disabled={busy || Boolean(result.error)}>
              {busy && <Loader2 className="size-4 animate-spin" />}Сохранить
            </Button>
          )}
        </div>
      }
    >
      {(blocked ?? (readOnly ? null : person.note)) && (
        <p role="status" className="mb-4 rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">{blocked ?? person.note}</p>
      )}
      {person.manual.length > 0 && (
        <p role="alert" className="mb-4 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm">
          Уже начислено вручную: {person.manual.map((m) => `${formatRub(m.amount)} «${m.reason}»`).join(", ")} — проверьте, чтобы не заплатить дважды
        </p>
      )}
      <ul className="divide-y rounded-lg border">
        {person.items.map((item) => {
          const l = line(item.id);
          return (
            <li key={item.id} className="flex min-w-0 flex-wrap items-center justify-between gap-3 p-3">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{item.label}</p>
                <div className="flex flex-wrap items-center gap-x-1 text-[13px] text-muted-foreground">
                  <AmountEditor
                    item={item}
                    value={overrides[item.id]?.amount}
                    disabled={readOnly}
                    onChange={(amount) => patchOverride(item.id, { amount })}
                  />
                  {item.type === "all" && " · если выполнены все пункты"}
                  {item.type === "plan" && ` · доля алкоголя: план ${view.plan.target != null ? `${view.plan.target.toLocaleString("ru-RU")}%` : "не задан"}, ${view.plan.actual != null ? `факт ${view.plan.actual.toLocaleString("ru-RU")}%` : view.plan.now != null ? `сейчас ${view.plan.now.toLocaleString("ru-RU")}%` : "факта пока нет"}`}
                </div>
                {item.id === inventoryItem?.id && <p className="text-[13px] text-muted-foreground">{inventoryHint(view)}</p>}
                {item.type === "done" && item.note && <p className="text-[13px] text-muted-foreground">{item.note}</p>}
                {manualNote(item, overrides[item.id], person)}
              </div>
              {item.type === "done" && (
                <Switch
                  checked={answers[item.id] === true}
                  disabled={readOnly}
                  aria-label={item.label}
                  onCheckedChange={(v) => setAnswers({ ...answers, [item.id]: v })}
                />
              )}
              {item.type === "each" && (
                <Input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={KPI_MAX_COUNT}
                  step={1}
                  disabled={readOnly}
                  aria-label={`${item.label}: количество`}
                  className="w-24 text-base sm:text-sm"
                  value={typeof answers[item.id] === "number" ? String(answers[item.id]) : ""}
                  placeholder="0"
                  onChange={(e) => setAnswers({ ...answers, [item.id]: e.target.value === "" ? 0 : Number(e.target.value) })}
                />
              )}
              {item.type === "each" && (
                <PositionsEditor
                  item={item}
                  names={positions[item.id] ?? []}
                  disabled={readOnly}
                  onChange={(names) => {
                    setPositions((p) => {
                      const { [item.id]: _d, ...rest } = p;
                      void _d;
                      return names.length ? { ...rest, [item.id]: names } : rest;
                    });
                    // Количество не меньше числа названных позиций.
                    const count = typeof answers[item.id] === "number" ? (answers[item.id] as number) : 0;
                    if (names.length > count) setAnswers({ ...answers, [item.id]: names.length });
                  }}
                />
              )}
              {(item.type === "plan" || item.type === "all") && (
                <StatusBadge tone={l?.counted ? "success" : "neutral"}>
                  {item.type === "plan" ? (l?.counted ? "Выполнен" : l?.note && !/при плане|вручную/.test(l.note) ? l.note : "Не выполнен") : l?.counted ? "Засчитан" : "Не засчитан"}
                </StatusBadge>
              )}
              {item.type === "plan" && !readOnly && (
                <div role="group" aria-label="Зачёт плана продаж" className="flex w-full flex-wrap items-center gap-1.5">
                  {PLAN_MODES.map((m) => (
                    <Button
                      key={m.value}
                      type="button"
                      size="sm"
                      variant={planMode(overrides[item.id]) === m.value ? "secondary" : "outline"}
                      aria-pressed={planMode(overrides[item.id]) === m.value}
                      onClick={() => patchOverride(item.id, { counted: m.value === "auto" ? undefined : m.value === "yes" })}
                    >
                      {m.label}
                    </Button>
                  ))}
                </div>
              )}
              {item.type === "plan" && l?.note && /при плане|вручную/.test(l.note) && (
                <p className="w-full text-[13px] text-muted-foreground">{l.note}</p>
              )}
            </li>
          );
        })}
      </ul>
      {result.error && <p role="alert" className="text-sm text-destructive">{result.error}</p>}
      {person.review && (
        <p className="text-[13px] text-muted-foreground">
          Сохранено {new Date(person.review.savedAt).toLocaleString("ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })}
          {person.review.savedBy ? ` · ${person.review.savedBy}` : ""}
        </p>
      )}
    </PayrollDetailDialog>
  );
}
