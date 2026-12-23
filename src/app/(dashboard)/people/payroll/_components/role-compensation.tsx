"use client";
import { useEffect, useState } from "react";
import { CalendarDays, Clock3, Percent, Layers3, Wallet, History, Sprout } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { DatePicker } from "@/components/ui/date-picker";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import type { PayrollData, PayRule, Rates } from "@/lib/payroll/types";
import { effectivePayModel, selectRule, hasShiftPay } from "@/lib/payroll/calculate";
import { extrasEligible } from "@/lib/payroll/upsell-share";
import { loadPayrollRules, saveRoleCompensation } from "../actions";
import { formatDayMonth, formatDayMonthTime } from "@/lib/format/date";
import { Skeleton } from "@/components/ui/skeleton";
import { unwrapAction } from "@/lib/actions/result";
import { PayrollDetailDialog } from "./payroll-detail-dialog";
import { PayrollMonthPicker } from "./payroll-month-picker";
import { CompensationRow, CompensationRates } from "./compensation-summary";
import { ExperienceScaleEditor } from "./experience-scale-editor";
import { RoleKpiTerms } from "./kpi-terms-editor";
import form from "@/app/(dashboard)/people/payroll/_components/payroll-payment-form.module.css";
import { Money, formatRub } from "@/components/shared/money";
import s from "./role-compensation.module.css";
type Panel = "salary" | "base" | "percent" | "extras" | "benefits" | "probation" | "history" | null;
const titles = { salary: "Месячный оклад", base: "Выход за смену", percent: "Процент от выручки", extras: "Дополнительные продажи", benefits: "Надбавки и чаевые", probation: "Ставка новичка", history: "История условий" };
const bases = { none: "Без процента", turnover: "Вся выручка", hookah: "Продажи кальянов", bar: "Продажи бара" };
const weekdays = ["Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье"];
/** Ставка из условий строкой: копейки — только если заданы, пустая — «—». */
const configRub = (value: number | null | undefined) =>
    formatRub(value, { fraction: typeof value === "number" && !Number.isInteger(value) });
const monthsLabel = (n: number) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? "месяц" : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? "месяца" : "месяцев"}`;
/** Ставка новичка строкой: «−500 ₽ и −1%», пустая — null. */
const probationLabel = (c: { probation_base_cut?: number; probation_percent_cut?: number }) =>
    [c.probation_base_cut ? `−${configRub(c.probation_base_cut)} выход` : null, c.probation_percent_cut ? `−${c.probation_percent_cut}% от продаж` : null].filter(Boolean).join(" и ") || null;
const dateLabel = (value: string) => formatDayMonth(value.slice(0, 10)) ?? value;
function NumberField({ label, value, onChange, percent = false }: {
    label: string;
    value: number | null;
    onChange: (value: number | null) => void;
    percent?: boolean;
}) {
    return <label className={s.field}><span>{label}</span><Input type="number" inputMode="decimal" min={0} max={percent ? 100 : 1000000} step="any" value={value ?? ""} placeholder="Не задано" onChange={e => onChange(e.target.value === "" ? null : Number(e.target.value))}/></label>;
}
export function RoleCompensation({ roleId }: {
    roleId: string;
}) {
    const [data, setData] = useState<PayrollData | null>(null), [error, setError] = useState("");
    const [panel, setPanel] = useState<Panel>(null), [busy, setBusy] = useState(false);
    const [draft, setDraft] = useState<PayRule | null>(null), [from, setFrom] = useState(""), [reason, setReason] = useState("");
    const [viewed, setViewed] = useState<PayRule | null>(null);
    const [scaleError, setScaleError] = useState("");
    const reload = async () => { const next = unwrapAction(await loadPayrollRules()); setData(next); };
    useEffect(() => { let alive = true; loadPayrollRules().then(unwrapAction).then(d => { if (alive)
        setData(d); }).catch(e => { if (alive)
        setError(e instanceof Error ? e.message : "Не удалось загрузить условия"); }); return () => { alive = false; }; }, [roleId]);
    if (error)
        return <p className={s.error}>{error}</p>;
    if (!data)
        return <div role="status" aria-label="Загружаем условия оплаты" className={s.page}>
            <Skeleton className="mb-6 h-7 w-44" />
            <div className={s.card}>{Array.from({ length: 5 }, (_, i) => <div key={i} className="flex min-h-[88px] items-center gap-4 border-b px-4 py-5 last:border-b-0 sm:px-6">
                <Skeleton className="size-5 shrink-0" />
                <div className="min-w-0 flex-1 space-y-2"><Skeleton className="h-4 w-1/3" /><Skeleton className="h-3.5 w-1/2" /></div>
                <Skeleton className="h-5 w-20 shrink-0" />
            </div>)}</div>
        </div>;
    const model = data.models.find(m => m.role_id === roleId && m.is_role_default && !m.archived);
    const versions = data.rules.filter(r => r.model_id === model?.id && !r.employee_id).sort((a, b) => b.valid_from.localeCompare(a.valid_from) || b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
    const today = new Date().toLocaleDateString("en-CA", { timeZone: data.timezone });
    const current = model ? selectRule(versions, { id: "", model_id: model.id } as Parameters<typeof selectRule>[1], today) : null;
    const latest = versions[0] ?? null;
    const effective = effectivePayModel(model ?? null, current);
    const shiftEnabled = hasShiftPay(model ?? null, current);
    const source = effective?.basis ?? "none";
    const departmentId = data.roles?.find(r => r.id === roleId)?.department_id ?? null;
    const departmentUpsell = Boolean(departmentId && data.upsellDepartments?.includes(departmentId));
    const canExtras = Boolean(model && (departmentUpsell || ["Мастер", "Бармен"].includes(model.role_name)));
    const extrasEnabled = Boolean(canExtras && model && extrasEligible(effective, model.role_name));
    const defaultDraft = (): PayRule => ({ id: "", model_id: model?.id ?? "", employee_id: null, valid_from: today, created_at: "", rates: {}, experience_steps: {}, monthly_amount: 0, tenure_requires_exam: false, config: { basis: "none", tips: false, experience: false, shift_pay: false, extras_enabled: false, knowledge_amount: 0, food_amount: 0, cleaner_bonus: 0 } });
    const open = (next: Panel) => { setScaleError(""); setPanel(next); setViewed(null); setFrom(next === "salary" ? `${(latest && latest.valid_from > today ? latest.valid_from : today).slice(0, 7)}-01` : latest && latest.valid_from > today ? latest.valid_from : today); setReason(""); const base = latest ?? defaultDraft(); setDraft(structuredClone({ ...base, monthly_amount: base.monthly_amount ?? model?.monthly_amount ?? 0, config: { basis: model?.basis ?? "none", tips: model?.tips ?? false, experience: model?.experience ?? false, knowledge_amount: model?.knowledge_amount ?? 0, food_amount: model?.food_amount ?? 0, cleaner_bonus: model?.cleaner_bonus ?? 0, ...base.config } })); };
    const patchConfig = (patch: PayRule["config"]) => setDraft(d => d ? { ...d, config: { ...d.config, ...patch } } : d);
    const setRate = (count: string, day: string, key: "base" | "percent", value: number | null) => setDraft(d => d ? { ...d, rates: { ...d.rates, [count]: { ...d.rates[count], [day]: { base: d.rates[count]?.[day]?.base ?? null, percent: d.rates[count]?.[day]?.percent ?? null, [key]: value } } } } : d);
    const setWholeWeek = (count: string, key: "base" | "percent", value: number | null) => setDraft(d => {
        if (!d)
            return d;
        const rates: Rates = structuredClone(d.rates);
        for (let day = 1; day <= 7; day++)
            rates[count] = { ...rates[count], [day]: { base: rates[count]?.[day]?.base ?? null, percent: rates[count]?.[day]?.percent ?? null, [key]: value } };
        return { ...d, rates };
    });
    const range = (key: "base" | "percent", count: string) => {
        const values = weekdays.map((_, i) => current?.rates[count]?.[String(i + 1)]?.[key] ?? null);
        return values.every(v => v === values[0]) ? values[0] : null;
    };
    const varying = (key: "base" | "percent") => ["1", "2"].some(c => new Set(weekdays.map((_, i) => current?.rates[c]?.[String(i + 1)]?.[key] ?? null)).size > 1);
    const save = async () => {
        if (!draft || (panel === "benefits" && draft.config.experience && scaleError))
            return;
        setBusy(true);
        try {
            unwrapAction(await saveRoleCompensation(roleId, { valid_from: from, reason: reason.trim(), rates: draft.rates, monthly_amount: draft.monthly_amount, experience_steps: draft.experience_steps, tenure_requires_exam: false, config: { ...draft.config, knowledge_amount: 0 } }, latest?.id ?? null));
            await reload();
            setPanel(null);
            toast.success("Новая версия условий сохранена");
        }
        catch (e) {
            toast.error(e instanceof Error ? e.message : "Не удалось сохранить условия");
        }
        finally {
            setBusy(false);
        }
    };
    const money = (key: "knowledge_amount" | "food_amount" | "cleaner_bonus") => effective?.[key] ?? 0;
    const benefitsTotal = money("food_amount") + money("cleaner_bonus");
    const probationMonths = effective?.probation_months ?? 0;
    const probationText = probationMonths > 0 && effective ? probationLabel(effective) : null;
    const future = latest && latest.valid_from > today;
    return <div className={s.page}>
  <div className={s.top}><div><h2>Оплата должности</h2><p>{current ? `Действует с ${dateLabel(current.valid_from)}` : "Условия ещё не заданы"}{future ? ` · новая версия с ${dateLabel(latest.valid_from)}` : ""}</p></div><Button variant="outline" size="sm" onClick={() => open("history")}><History className="size-4"/>История условий</Button></div>
  <div className={s.card}>
   <CompensationRow title="Месячный оклад" hint="По основной должности, независимо от смен подмены" icon={<CalendarDays size={20}/>} onEdit={() => open("salary")}><strong className={s.value}><Money value={effective?.monthly_amount ?? 0} fraction="auto" /></strong><small className={s.subvalue}>за месяц</small></CompensationRow>
  </div>
  <div className={s.section}><h3>За отработанные смены</h3><span>По должности в графике</span></div>
  <div className={s.card}>
   <CompensationRow title="Выход за смену" hint={varying("base") ? "Разные ставки по дням недели" : shiftEnabled ? (model?.role_name === "Мастер" ? "Все мастера за рабочий день" : model?.role_name === "Бармен" ? "Все бармены за рабочий день" : "Фиксированная сумма за выход") : "Сменная часть выключена"} icon={<Clock3 size={20}/>} onEdit={() => open("base")}>{!shiftEnabled ? <strong className={s.value}>Выключено</strong> : varying("base") ? <strong className={s.value}>По дням недели</strong> : <CompensationRates solo={range("base", "1")} team={range("base", "2")}/>}</CompensationRow>
   <CompensationRow title="Процент от выручки" hint={bases[source]} icon={<Percent size={20}/>} onEdit={() => open("percent")}>{!shiftEnabled || source === "none" ? <strong className={s.value}>Выключен</strong> : varying("percent") ? <strong className={s.value}>По дням недели</strong> : <CompensationRates solo={range("percent", "1")} team={range("percent", "2")} unit="%"/>}</CompensationRow>
   {canExtras && <CompensationRow title="Дополнительные продажи" hint="Общие допродажи делятся между сотрудниками за рабочий день" icon={<Layers3 size={20}/>} onEdit={() => open("extras")}><strong className={s.value}>{extrasEnabled ? "Поровну на смену" : "Выключены"}</strong></CompensationRow>}
   <CompensationRow title="Надбавки и чаевые" hint={[effective?.experience ? "Стаж" : null, money("food_amount") ? "Питание" : null, money("cleaner_bonus") ? "Клининг" : null, effective?.tips ? "Чаевые" : null].filter(Boolean).join(" · ") || "Не включены"} icon={<Wallet size={20}/>} onEdit={() => open("benefits")}><strong className={s.value}>{benefitsTotal ? <Money value={benefitsTotal} fraction="auto" /> : effective?.experience ? "По стажу" : effective?.tips ? "Чаевые" : "Не включены"}</strong><small className={s.subvalue}>{benefitsTotal ? `по условиям смены${effective?.experience ? " + стаж" : ""}` : effective?.tips ? "чаевые распределяются поровну" : ""}</small></CompensationRow>
   {shiftEnabled && <CompensationRow title="Ставка новичка" hint={probationText ? `Первые ${monthsLabel(probationMonths)} от даты трудоустройства` : "Новичкам — та же ставка, что и всем"} icon={<Sprout size={20}/>} onEdit={() => open("probation")}><strong className={s.value}>{probationText ?? "Не задана"}</strong></CompensationRow>}
  </div>
  <RoleKpiTerms roleId={roleId} roleName={data.roles?.find(r => r.id === roleId)?.name ?? "Должность"} />
  <PayrollDetailDialog open={Boolean(panel)} onOpenChange={v => { if (!v && !busy)
        setPanel(null); }} title={panel ? titles[panel] : "Оплата должности"} description={data.roles?.find(r => r.id === roleId)?.name ?? "Правила начисления зарплаты"} footer={panel !== "history" ? <><Button variant="outline" disabled={busy} onClick={() => setPanel(null)}>Отмена</Button><Button disabled={busy || !from || reason.trim().length < 3 || Boolean(panel === "benefits" && draft?.config.experience && scaleError)} onClick={() => void save()}>{busy ? "Сохраняем…" : "Сохранить условия"}</Button></> : undefined}>
   {panel === "history" ? <div className={s.history}>{versions.map(r => <button key={r.id} onClick={() => setViewed(viewed?.id === r.id ? null : r)}><span>С {dateLabel(r.valid_from)}</span><strong><Money value={r.monthly_amount ?? model?.monthly_amount ?? 0} fraction="auto" /> / месяц</strong><small>{r.change_reason ?? "Перенесённые условия"} · {formatDayMonthTime(r.created_at, undefined, data.timezone)}{r.created_by ? ` · ${data.staff.find(p => p.user_id === r.created_by)?.name ?? "Пользователь системы"}` : r.change_reason ? " · система" : " · импорт"}</small>{viewed?.id === r.id && <div className={s.version}><p>{bases[r.config.basis ?? model?.basis ?? "none"]}</p>{Object.entries(r.rates).map(([count, days]) => <p key={count}>{count} сотрудника: {Object.entries(days).map(([day, rate]) => `${weekdays[Number(day) - 1]} ${configRub(rate.base)} + ${rate.percent ?? "—"}%`).join("; ")}</p>)}<p>Стаж: {Object.entries(r.experience_steps).map(([m, n]) => `${m} мес. — ${configRub(n)}`).join("; ") || "нет шкалы"}</p><p>Питание: {configRub(r.config.food_amount ?? model?.food_amount ?? 0)} · клининг: {configRub(r.config.cleaner_bonus ?? model?.cleaner_bonus ?? 0)}</p>{(r.config.probation_months ?? 0) > 0 && probationLabel(r.config) && <p>Ставка новичка: {probationLabel(r.config)}, первые {monthsLabel(r.config.probation_months ?? 0)}</p>}</div>}</button>)}{!versions.length && <p>Первая версия появится после сохранения условий.</p>}</div> : draft && <div className={form.form}>
    {panel === "salary" && <NumberField label="Оклад за полный месяц, ₽" value={draft.monthly_amount ?? 0} onChange={v => setDraft({ ...draft, monthly_amount: v ?? 0 })}/>}
    {panel === "base" && <label className={s.toggle}><span>Начислять оплату за смены</span><Switch checked={draft.config.shift_pay ?? shiftEnabled} onCheckedChange={v => patchConfig({ shift_pay: v })}/></label>}
    {(panel === "base" || panel === "percent") && <>
     {panel === "percent" && <div className="space-y-2"><Label>От чего считать процент</Label><Select value={draft.config.basis ?? "none"} onValueChange={v => patchConfig({ basis: v as PayRule["config"]["basis"] })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{Object.entries(bases).map(([key, label]) => <SelectItem key={key} value={key}>{label}</SelectItem>)}</SelectContent></Select></div>}
     <div className={s.grid}>{["1", "2"].map(count => <NumberField key={count} label={count === "1" ? "В одиночку" : "Вдвоём"} percent={panel === "percent"} value={draft.rates[count]?.["1"]?.[panel] ?? null} onChange={v => setWholeWeek(count, panel, v)}/>)}</div>
     <details className={s.weekdays}><summary>Ставки по дням недели</summary>{["1", "2"].map(count => <div key={count}><h4>{count === "1" ? "В одиночку" : "Вдвоём"}</h4>{weekdays.map((day, i) => <NumberField key={day} label={day} percent={panel === "percent"} value={draft.rates[count]?.[String(i + 1)]?.[panel] ?? null} onChange={v => setRate(count, String(i + 1), panel, v)}/>)}</div>)}</details>
     {Object.keys(draft.rates).some(c => !["1", "2"].includes(c)) && <p className={s.note}>Прежние ставки для команд другого размера сохраняются в этой версии.</p>}
    </>}
    {panel === "extras" && <><label className={s.toggle}><span>Учитывать общие допродажи</span><Switch checked={draft.config.extras_enabled ?? extrasEnabled} onCheckedChange={v => patchConfig({ extras_enabled: v })}/></label><p className={s.note}>{departmentUpsell ? "Сумма допродаж подразделения делится поровну между сотрудниками смены, у которых они включены." : `Сумма из отчёта продаж Quick Resto распределяется поровну между ${model?.role_name === "Мастер" ? "мастерами" : "барменами"} за рабочий день.`}</p></>}
    {panel === "probation" && <>
     <NumberField label="Сколько месяцев от даты трудоустройства" value={draft.config.probation_months ?? 0} onChange={v => patchConfig({ probation_months: v === null ? 0 : Math.max(0, Math.min(12, Math.trunc(v))) })}/>
     <div className={s.grid}><NumberField label="Выход меньше на, ₽" value={draft.config.probation_base_cut ?? 0} onChange={v => patchConfig({ probation_base_cut: v ?? 0 })}/><NumberField label="Процент меньше на" percent value={draft.config.probation_percent_cut ?? 0} onChange={v => patchConfig({ probation_percent_cut: v ?? 0 })}/></div>
     <p className={s.note}>Действует для всех дней недели и любого состава смены: например, выход 2500 ₽ и 6% станут 2000 ₽ и 5%. Срок считается от даты трудоустройства в карточке сотрудника; смены до этой даты (например, подменой) и после срока идут по обычной ставке. 0 месяцев — ставка новичка выключена.</p>
    </>}
    {panel === "benefits" && <>
     <div className={s.grid}>{([['food_amount', 'Питание за выход, ₽'], ['cleaner_bonus', 'Если нет клиннера, ₽']] as const).map(([key, label]) => <NumberField key={key} label={label} value={draft.config[key] ?? 0} onChange={v => patchConfig({ [key]: v ?? 0 })}/>)}</div>
     <label className={s.toggle}><span>Распределять чаевые</span><Switch checked={draft.config.tips ?? false} onCheckedChange={v => patchConfig({ tips: v })}/></label>
     <label className={s.toggle}><span>Надбавка за стаж</span><Switch checked={draft.config.experience ?? false} onCheckedChange={v => patchConfig({ experience: v })}/></label>
     {draft.config.experience && <><p className={s.note}>{data.settings?.experience_starts_on ? `Начисление с ${dateLabel(data.settings.experience_starts_on)}. Дата общая для заведения.` : "Назначьте дату начала начисления стажа в настройках оплаты заведения."}</p><ExperienceScaleEditor value={draft.experience_steps} disabled={busy} onError={setScaleError} onChange={experience_steps => setDraft(d => d ? { ...d, experience_steps } : d)}/></>}
    </>}
    <div className={s.effective}><div className="space-y-2"><Label>{panel === "salary" ? "С какого месяца" : "Действует с"}</Label>{panel === "salary" ? <PayrollMonthPicker variant="field" prefix="" ariaLabel="Месяц начала оклада" value={from} min={data.settings?.starts_on ?? "2026-09-01"} onChange={setFrom}/> : <DatePicker value={from} onChange={setFrom} clearable={false}/>}</div><div className="space-y-2"><Label htmlFor="compensation-reason">Причина изменения <span className="text-destructive">*</span></Label><Textarea id="compensation-reason" placeholder="Что изменилось и почему" value={reason} onChange={e => setReason(e.target.value)}/>{reason.trim().length < 3 && <p className={s.note}>Укажите причину, хотя бы несколько слов, — без неё кнопка «Сохранить условия» неактивна.</p>}</div><p className={s.note}>Сохраняется новая версия условий. Утверждённые начисления остаются в истории.</p></div>
   </div>}
  </PayrollDetailDialog>
 </div>;
}
