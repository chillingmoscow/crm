"use client";
import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { formatDayMonth } from "@/lib/format/date";
import { unwrapAction } from "@/lib/actions/result";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { OptionSelect } from "@/components/ui/option-select";
import { previewLateness } from "@/lib/payroll/discipline";
import { ProfileSection } from "@/components/shared/profile-section";
import { SettingsEditDrawer, SettingsList, SettingsRow, SettingsRowsSkeleton } from "@/components/shared/settings-list";
import { latenessSummary, warningsSummary } from "@/lib/payroll/settings-summary";
import {
  loadDisciplineSettings,
  saveDisciplineSettings,
  type DisciplineSettings as Settings,
} from "../journal-actions";
/** Что правит открытая панель; запись правил в базе одна на все строки. */
type Part = "all" | "late" | "warnings" | "missing" | "unclosed";
const PART_TITLE: Record<Part, string> = {
  all: "Автоматические правила",
  late: "Опоздания",
  warnings: "Предупреждения",
  missing: "Нет отметки о смене",
  unclosed: "Не закрыта персональная смена",
};
const money = (amount: number) => amount.toLocaleString("ru-RU");
type NumericKey =
  | "late_grace"
  | "late_step"
  | "late_amount"
  | "late_max"
  | "missing_amount"
  | "unclosed_amount";
function isInvalid(data: Settings) {
  return (
    data.late_step < 1 ||
    data.late_step > 120 ||
    data.late_grace < 0 ||
    data.late_grace > 120 ||
    [data.late_step, data.late_grace].some((n) => !Number.isInteger(n)) ||
    [
      data.late_amount,
      data.late_max,
      data.missing_amount,
      data.unclosed_amount,
    ].some((n) => !Number.isFinite(n) || n < 0 || n > 1e6) ||
    data.warning_steps.some(
      (s, i) =>
        !Number.isInteger(s.count) ||
        s.count < 1 ||
        s.count > 1000 ||
        s.amount <= 0 ||
        s.amount > 1e6 ||
        (i > 0 && s.count <= data.warning_steps[i - 1].count),
    ) ||
    data.late_tiers.length > 10 ||
    data.late_tiers.some(
      (t, i) =>
        !Number.isInteger(t.minutes) ||
        t.minutes > 1440 ||
        t.minutes <= (i > 0 ? data.late_tiers[i - 1].minutes : data.late_grace) ||
        !Number.isFinite(t.amount) ||
        t.amount <= 0 ||
        t.amount > 1e6,
    )
  );
}
export function DisciplineSettings() {
  const [data, setData] = useState<Settings | null>(null);
  const [saved, setSaved] = useState<Settings | null>(null);
  const [error, setError] = useState("");
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [example, setExample] = useState(22);
  // Содержимое панели держим и после закрытия: она уезжает заполненной.
  const [part, setPart] = useState<Part>("all");
  const [open, setOpen] = useState(false);
  const edit = (next: Part) => {
    setPart(next);
    setOpen(true);
  };
  useEffect(() => {
    let alive = true;
    loadDisciplineSettings()
      .then(unwrapAction)
      .then((value) => {
        if (!alive) return;
        if (!value) {
          setMissing(true);
          return;
        }
        const normalized = { ...value, late_tiers: value.late_tiers ?? [] };
        setData(normalized);
        setSaved(normalized);
      })
      .catch((e) => {
        if (alive) setError(e.message);
      });
    return () => {
      alive = false;
    };
  }, []);
  const dirty = !!data && JSON.stringify(data) !== JSON.stringify(saved);
  const invalid = !!data && isInvalid(data);
  const save = async () => {
    if (!data || invalid) return false;
    setBusy(true);
    try {
      unwrapAction(await saveDisciplineSettings(data));
      const next = unwrapAction(await loadDisciplineSettings());
      if (!next) throw new Error("Не удалось прочитать сохранённые правила");
      setData(next);
      setSaved(next);
      toast.success("Правила сохранены");
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось сохранить");
      return false;
    } finally {
      setBusy(false);
    }
  };
  if (missing)
    return (
      <ProfileSection title="Автоматические правила">
        <p className="text-sm text-muted-foreground">
          Правила для заведения ещё не созданы
        </p>
      </ProfileSection>
    );
  if (error)
    return (
      <ProfileSection title="Автоматические правила">
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      </ProfileSection>
    );
  if (!data || !saved)
    return (
      <ProfileSection title="Автоматические правила">
        <SettingsList>
          <SettingsRowsSkeleton rows={5} label="Загружаем автоматические правила" />
        </SettingsList>
      </ProfileSection>
    );
  const change = (patch: Partial<Settings>) =>
    setData((current) => current && { ...current, ...patch });
  const preview = previewLateness(example * 60, data);
  const outcome = (kind: typeof preview.kind) =>
    ({
      disabled: "Правило выключено",
      on_time: "Без предупреждения и штрафа",
      warning: "Предупреждение",
      deduction: "Штраф",
    })[kind];
  const numeric = (
    key: NumericKey,
    label: string,
    unit: string,
    min = 0,
    max = 1e6,
  ) => (
    <div className="space-y-2">
      <Label htmlFor={`discipline-${key}`}>{label}</Label>
      <div className="relative">
        <Input
          id={`discipline-${key}`}
          type="number"
          min={min}
          max={max}
          step={key === "late_step" || key === "late_grace" ? 1 : "0.01"}
          className="pr-14 tabular-nums"
          value={data[key]}
          onChange={(e) => change({ [key]: Number(e.target.value) })}
        />
        <span
          aria-hidden
          className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm font-normal text-muted-foreground"
        >
          {unit}
        </span>
      </div>
    </div>
  );
  // Строки списка показывают сохранённое, а не правки в открытой панели.
  const active = saved.enabled;
  return (
    <div id="automatic-payroll-rules" className="scroll-mt-6">
      <ProfileSection
        title="Автоматические правила"
        description={`Действуют с ${formatDayMonth(saved.valid_from.slice(0, 10))}, прежние записи сохраняются`}
      >
        <SettingsList>
          <SettingsRow
            title="Правила заведения"
            on={active}
            value={active ? undefined : "Штрафы и предупреждения сами не создаются"}
            onAction={() => edit("all")}
          />
          <SettingsRow
            title={PART_TITLE.late}
            on={active && saved.late_enabled}
            value={latenessSummary(saved)}
            onAction={() => edit("late")}
          />
          <SettingsRow
            title={PART_TITLE.warnings}
            on={active}
            value={warningsSummary(saved.warning_steps)}
            onAction={() => edit("warnings")}
          />
          <SettingsRow
            title={PART_TITLE.missing}
            on={active && saved.missing_enabled}
            value={`Первый случай за месяц — предупреждение, следующие по ${money(saved.missing_amount)} ₽`}
            onAction={() => edit("missing")}
          />
          <SettingsRow
            title={PART_TITLE.unclosed}
            on={active && saved.unclosed_enabled}
            value={`Штраф ${money(saved.unclosed_amount)} ₽ спустя 24 часа`}
            onAction={() => edit("unclosed")}
          />
        </SettingsList>
      </ProfileSection>
      <SettingsEditDrawer
        open={open}
        onClose={() => setOpen(false)}
        title={PART_TITLE[part]}
        dirty={dirty}
        saving={busy}
        blocked={
          invalid
            ? "Проверьте суммы и порядок порогов. Период — от 1 до 120 минут, минуты ступеней возрастают и больше времени предупреждения"
            : null
        }
        onSave={save}
        onReset={() => setData(saved)}
      >
        <fieldset disabled={busy} className="flex min-w-0 flex-col gap-5">
          {part !== "all" && !data.enabled && (
            <p className="text-sm text-muted-foreground">
              Автоматические правила заведения выключены, поэтому это правило не действует. Включите их в строке
              «Правила заведения».
            </p>
          )}
          {part === "all" && (
            <>
              <div className="flex items-center justify-between gap-4">
                <Label htmlFor="discipline-enabled">Автоматические правила</Label>
                <Switch
                  id="discipline-enabled"
                  checked={data.enabled}
                  onCheckedChange={(enabled) => change({ enabled })}
                />
              </div>
              <p className="text-[13px] text-muted-foreground">
                Выключатель действует на все правила сразу: опоздания, предупреждения, отметки и незакрытые смены.
                Уже созданные записи остаются.
              </p>
            </>
          )}
          {part === "late" && (
            <>
              <div className="flex items-center justify-between gap-4">
                <Label htmlFor="discipline-late">Учитывать опоздания</Label>
                <Switch
                  id="discipline-late"
                  checked={data.late_enabled}
                  onCheckedChange={(late_enabled) => change({ late_enabled })}
                />
              </div>
            <fieldset
              disabled={!data.enabled || !data.late_enabled}
              className="min-w-0 space-y-5 disabled:opacity-50"
            >
              {numeric("late_grace", "Предупреждение до", "мин", 0, 120)}
              <div className="space-y-2">
                <p className="text-sm font-medium">Ступени штрафа</p>
                <div className="overflow-hidden rounded-lg border">
                  <div className="grid grid-cols-[1fr_1fr_36px] gap-3 bg-muted/40 px-3 py-2.5 text-xs font-medium text-muted-foreground">
                    <span>Опоздание до, мин</span>
                    <span>Штраф, ₽</span>
                    <span />
                  </div>
                  {data.late_tiers.map((tier, i) => (
                    <div
                      key={i}
                      className="grid grid-cols-[1fr_1fr_36px] items-center gap-3 border-t px-3 py-2"
                    >
                      <Input
                        aria-label={`Минуты ступени ${i + 1}`}
                        type="number"
                        min={1}
                        max={1440}
                        value={tier.minutes}
                        className="tabular-nums"
                        onChange={(e) =>
                          change({
                            late_tiers: data.late_tiers.map((t, n) =>
                              n === i ? { ...t, minutes: Number(e.target.value) } : t,
                            ),
                          })
                        }
                      />
                      <Input
                        aria-label={`Штраф ступени ${i + 1}`}
                        type="number"
                        min={1}
                        max={1e6}
                        value={tier.amount}
                        className="tabular-nums"
                        onChange={(e) =>
                          change({
                            late_tiers: data.late_tiers.map((t, n) =>
                              n === i ? { ...t, amount: Number(e.target.value) } : t,
                            ),
                          })
                        }
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Удалить ступень ${i + 1}`}
                        onClick={() =>
                          change({ late_tiers: data.late_tiers.filter((_, n) => n !== i) })
                        }
                      >
                        <Trash2 className="size-4 text-muted-foreground" />
                      </Button>
                    </div>
                  ))}
                  {!data.late_tiers.length && (
                    <p className="border-t p-3 text-sm text-muted-foreground">
                      Ступеней нет — после предупреждения сразу действует формула ниже.
                    </p>
                  )}
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={data.late_tiers.length >= 10}
                  onClick={() =>
                    change({
                      late_tiers: [
                        ...data.late_tiers,
                        {
                          minutes: Math.min(
                            1440,
                            (data.late_tiers.at(-1)?.minutes ?? data.late_grace) + 5,
                          ),
                          amount: data.late_tiers.at(-1)?.amount ?? 100,
                        },
                      ],
                    })
                  }
                >
                  <Plus className="size-4" />
                  Добавить ступень
                </Button>
              </div>
              <div className="space-y-2">
                <p className="text-sm font-medium">
                  {data.late_tiers.length ? "Дольше последней ступени" : "После предупреждения"}
                </p>
                <div className="grid gap-4 sm:grid-cols-2">
                  {numeric("late_amount", "Штраф", "₽")}
                  {numeric("late_step", "За каждые начатые", "мин", 1, 120)}
                </div>
              </div>
              {numeric("late_max", "Максимум за смену", "₽")}
              <div className="space-y-2">
                <Label htmlFor="late-payment-medium">Как учитывать штраф</Label>
                <OptionSelect
                  id="late-payment-medium"
                  className="w-full"
                  value={data.late_bonus ? "bonus" : "money"}
                  onValueChange={(v) => change({ late_bonus: v === "bonus" })}
                  options={[
                    {
                      value: "bonus",
                      label: "Сначала бонусами, иначе целиком деньгами",
                    },
                    { value: "money", label: "Всегда деньгами" },
                  ]}
                />
              </div>
            </fieldset>
            <div className="min-w-0 rounded-lg border bg-muted/20 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <Label htmlFor="lateness-example">Проверить на примере</Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="lateness-example"
                    type="number"
                    min={0}
                    max={1440}
                    step={1}
                    value={example}
                    className="h-9 w-24 text-right tabular-nums"
                    onChange={(e) =>
                      setExample(
                        Math.min(1440, Math.max(0, Number(e.target.value))),
                      )
                    }
                  />
                  <span className="text-sm text-muted-foreground">мин</span>
                </div>
              </div>
              <div aria-live="polite" className="my-5">
                <p className="text-sm text-muted-foreground">
                  {outcome(preview.kind)}
                </p>
                <p className="mt-1 text-xl font-semibold tabular-nums">
                  {preview.kind === "deduction"
                    ? `${money(preview.amount)} ${data.late_bonus ? "бонусов / ₽" : "₽"}`
                    : "0 ₽"}
                </p>
                {preview.kind === "deduction" && (
                  <p className="mt-2 text-xs text-muted-foreground">
                    {preview.tier
                      ? `Ступень «до ${preview.tier.minutes} мин»`
                      : `${preview.periods} × ${money(data.late_amount)}`}
                    {preview.capped ? `, максимум ${money(data.late_max)}` : ""}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {[3, 10, 22, 60].map((n) => (
                  <button
                    type="button"
                    key={n}
                    aria-pressed={example === n}
                    onClick={() => setExample(n)}
                    className="rounded-md border bg-background px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {n} мин
                  </button>
                ))}
              </div>
              <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
                После {data.late_grace} мин штраф считается за всё опоздание:
                сначала по ступеням, дольше последней — по формуле от нуля
                минут. Секунды округляются до ближайшей минуты.
              </p>
            </div>
              <p className="text-xs text-muted-foreground">
                Сравниваем начало в графике и отметку прихода. Длительность смены не учитывается. Для подменных
                сотрудников штраф по QR-отметкам не начисляется.
              </p>
            </>
          )}
          {part === "warnings" && (
            <>
              <p className="text-[13px] text-muted-foreground">
                Считаются за месяц. Каждый достигнутый порог добавляет отдельный штраф.
              </p>
          <fieldset
            disabled={!data.enabled}
            className="min-w-0 space-y-3 disabled:opacity-50"
          >
            <div className="overflow-hidden rounded-lg border">
              <div className="grid grid-cols-[1fr_1fr_36px] gap-3 bg-muted/40 px-3 py-2.5 text-xs font-medium text-muted-foreground">
                <span>Предупреждений</span>
                <span>Добавить штраф, ₽</span>
                <span />
              </div>
              {data.warning_steps.map((step, i) => (
                <div
                  key={i}
                  className="grid grid-cols-[1fr_1fr_36px] items-center gap-3 border-t px-3 py-2"
                >
                  <Input
                    aria-label={`Предупреждений для порога ${i + 1}`}
                    type="number"
                    min={1}
                    max={1000}
                    value={step.count}
                    onChange={(e) =>
                      change({
                        warning_steps: data.warning_steps.map((s, n) =>
                          n === i ? { ...s, count: Number(e.target.value) } : s,
                        ),
                      })
                    }
                  />
                  <Input
                    aria-label={`Сумма штрафа для порога ${i + 1}`}
                    type="number"
                    min={1}
                    max={1e6}
                    value={step.amount}
                    onChange={(e) =>
                      change({
                        warning_steps: data.warning_steps.map((s, n) =>
                          n === i
                            ? { ...s, amount: Number(e.target.value) }
                            : s,
                        ),
                      })
                    }
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Удалить порог ${i + 1}`}
                    onClick={() =>
                      change({
                        warning_steps: data.warning_steps.filter(
                          (_, n) => n !== i,
                        ),
                      })
                    }
                  >
                    <Trash2 className="size-4 text-muted-foreground" />
                  </Button>
                </div>
              ))}
              {!data.warning_steps.length && (
                <p className="p-3 text-sm text-muted-foreground">
                  Предупреждения сохраняются без автоматического штрафа.
                </p>
              )}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={data.warning_steps.length >= 20}
              onClick={() =>
                change({
                  warning_steps: [
                    ...data.warning_steps,
                    {
                      count: Math.min(
                        1000,
                        (data.warning_steps.at(-1)?.count ?? 0) + 5,
                      ),
                      amount: 500,
                    },
                  ],
                })
              }
            >
              <Plus className="size-4" />
              Добавить порог
            </Button>
          </fieldset>
            </>
          )}
          {part === "missing" && (
            <>
              <div className="flex items-center justify-between gap-4">
                <Label htmlFor="missing-clockin-enabled">Следить за отметками</Label>
                <Switch
                  id="missing-clockin-enabled"
                  checked={data.missing_enabled}
                  onCheckedChange={(missing_enabled) => change({ missing_enabled })}
                />
              </div>
              <fieldset disabled={!data.enabled || !data.missing_enabled} className="space-y-2 disabled:opacity-50">
                {numeric("missing_amount", "Повторно за месяц", "₽")}
                <p className="text-[13px] text-muted-foreground">
                  Первый случай — предупреждение. При сбое загрузки данных штраф не создаётся.
                </p>
              </fieldset>
            </>
          )}
          {part === "unclosed" && (
            <>
              <div className="flex items-center justify-between gap-4">
                <Label htmlFor="unclosed-shift-enabled">Следить за закрытием смены</Label>
                <Switch
                  id="unclosed-shift-enabled"
                  checked={data.unclosed_enabled}
                  onCheckedChange={(unclosed_enabled) => change({ unclosed_enabled })}
                />
              </div>
              <fieldset disabled={!data.enabled || !data.unclosed_enabled} className="space-y-2 disabled:opacity-50">
                {numeric("unclosed_amount", "Штраф спустя 24 часа", "₽")}
              </fieldset>
            </>
          )}
        </fieldset>
      </SettingsEditDrawer>
    </div>
  );
}
