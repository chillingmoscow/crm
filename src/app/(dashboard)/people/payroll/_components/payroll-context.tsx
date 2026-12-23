"use client";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { loadEmployeePayroll, loadPayroll, reconcileTips } from "../actions";
import { unwrapAction } from "@/lib/actions/result";
import type { PayrollData } from "@/lib/payroll/types";
import { Money, formatRub } from "@/components/shared/money";
import { StatusBadge } from "@/components/ui/status-badge";
import { selectClass } from "./select-class";
import { StaffPaySheet } from "./staff-pay-sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { RefreshFailedNotice, useAutoRefresh } from "./auto-refresh";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { OptionSelect } from "@/components/ui/option-select";
import { DayTeamSkeleton } from "@/app/(dashboard)/sales/_components/day-team";
import { memberTotal, nativeDayMembers } from "@/lib/sales/day-context";
import { toast } from "sonner";
import { docNumber } from "@/lib/format/number";
import { PayrollEmployeeCell } from "./payroll-employee-cell";
import { Metric, MetricStrip } from "@/components/shared/metric-strip";
import { AnimatedMoney } from "@/components/shared/animated-money";
import { Field } from "@/components/ui/field";
import { businessDate } from "@/lib/sales/time";
import { countRu } from "@/lib/format/plural";
import { tipMatch } from "@/lib/payroll/calculate";
import type { Adjustment, Attendance, Cashbox } from "@/lib/payroll/types";
import { withoutDuplicateStationFacts } from "@/lib/payroll/attendance";
import type { Shift } from "@/lib/schedule/types";
import {
  CardSection,
  CardTable,
} from "@/components/shared/card-table";
/** Вкладка «Оплата» в карточке сотрудника: расчётный лист за выбранный месяц. */
export function StaffPayPanel({
  userId,
  initialMonth,
}: {
  userId: string;
  /** Месяц из ссылки «Зарплаты»; вне доступного окна — текущий. */
  initialMonth?: string;
}) {
  const [data, setData] = useState<PayrollData | null>(null),
    [error, setError] = useState(""),
    [picked, setPicked] = useState<string | null>(initialMonth ?? null);
  // Только зарплата этого сотрудника: полную ведомость заведения ради одной
  // вкладки не читаем.
  const reload = useCallback(async () => {
    setData(unwrapAction(await loadEmployeePayroll(userId)));
  }, [userId]);
  const load = useCallback(() => {
    setError("");
    void reload().catch((e) =>
      setError(e instanceof Error ? e.message : "Не удалось загрузить расчёт"),
    );
  }, [reload]);
  useEffect(() => {
    setData(null);
    setPicked(initialMonth ?? null);
    load();
  }, [userId, initialMonth, load]);
  // Расчёт идёт весь день (смены, допродажи): пока вкладка открыта, суммы
  // обновляются сами раз в минуту.
  const autoRefresh = useAutoRefresh(reload, 60000);
  const shell = "flex w-full flex-col gap-5";
  if (error)
    return (
      <div className={shell}>
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm"
        >
          <span>Не удалось загрузить расчёт. {error}</span>
          <Button variant="outline" size="sm" onClick={load}>
            Повторить
          </Button>
        </div>
      </div>
    );
  if (!data)
    return (
      <div className={shell} role="status" aria-busy="true" aria-label="Загружаем расчёт">
        <Skeleton className="h-9 w-52" />
        <Skeleton className="h-[148px] rounded-[14px]" />
        <Skeleton className="h-[220px] rounded-[14px]" />
        <Skeleton className="h-[120px] rounded-[14px]" />
      </div>
    );
  const employee = data.employees.find((e) => e.local_user_id === userId);
  if (!employee)
    return (
      <div className={shell}>
        <section className="rounded-[14px] border bg-card p-5">
          <h2 className="text-base font-semibold">Расчёта пока нет</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Карточка сотрудника ещё не связана с зарплатой.
            {data.permissions.includes("payroll.view") && (
              <>
                {" "}
                Свяжите её в разделе{" "}
                <Link href="/people/payroll" className="font-medium text-brand hover:underline">
                  Зарплата
                </Link>
                .
              </>
            )}
          </p>
        </section>
      </div>
    );
  // Открываем текущий месяц заведения, а не месяц начала учёта.
  const current = `${(data.asOfDate ?? new Date().toISOString()).slice(0, 7)}-01`;
  const firstAccrual = data.accruals
    .filter((a) => a.employee_id === employee.id)
    .reduce<string | null>(
      (min, a) => (min === null || a.business_date < min ? a.business_date : min),
      null,
    );
  const earliest = `${(data.settings?.starts_on ?? firstAccrual ?? current).slice(0, 7)}-01`;
  const min = earliest > current ? current : earliest;
  const month = picked && picked >= min && picked <= current ? picked : current;
  return (
    <>
      {autoRefresh.failed && (
        <RefreshFailedNotice {...autoRefresh} className="mb-4 w-full" />
      )}
      <StaffPaySheet
        data={data}
        employee={employee}
        month={month}
        minMonth={min}
        maxMonth={current}
        onMonth={setPicked}
        onChange={reload}
      />
    </>
  );
}
type TeamRow = {
  key: string;
  employeeId?: string;
  userId?: string;
  name: string;
  role: string | null;
  avatarUrl?: string | null;
  planned: Shift[];
  fact: Attendance[];
  hours: number | null;
  /** Часы взяты из графика: отметки прихода нет. */
  hoursFromPlan: boolean;
  salary: number | null;
  tips: number | null;
  issues: string[];
  marks: Adjustment[];
};

const hoursBetween = (from: string, to: string | null) =>
  to ? Math.max(0, (Date.parse(to) - Date.parse(from)) / 3600000) : null;
const hoursLabel = (h: number | null) =>
  h === null ? "—" : new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(h);

/**
 * Вкладка «Команда» экрана смены: итоги, таблица сотрудников (график, факт,
 * часы, зарплата, чаевые, отметки) и выдача чаевых одной строкой. Счёт и
 * статья выдачи берутся из настроек зарплаты; выбрать их вручную можно, только
 * если настройки не заданы.
 */
export function PayrollDayPanel({
  date,
  turnover,
}: {
  date: string;
  /** Оборот смены — для доли начислений. */
  turnover?: number | null;
}) {
  const [data, setData] = useState<PayrollData | null>(null),
    [error, setError] = useState(""),
    [bankPick, setBankPick] = useState(""),
    [categoryPick, setCategoryPick] = useState(""),
    [reason, setReason] = useState(""),
    [busy, setBusy] = useState(false);
  const reload = useCallback(async () => {
    const d = unwrapAction(await loadPayroll());
    if (!d.permissions.includes("payroll.view"))
      throw new Error(
        "Начисления команды доступны при наличии права просмотра зарплаты",
      );
    setData(d);
  }, []);
  useEffect(() => {
    setError("");
    void reload().catch((e) => setError(e instanceof Error ? e.message : "Не удалось загрузить команду"));
  }, [date, reload]);
  if (error)
    return (
      <p className="rounded-[14px] border bg-card p-5 text-sm text-muted-foreground">
        {error}
      </p>
    );
  if (!data)
    return (
      <div className="rounded-[14px] border bg-card p-5">
        <DayTeamSkeleton label="Загружаем расчёт команды" />
      </div>
    );

  // Имя ведёт в карточку сотрудника — только если её можно открыть
  // (страница карточки требует обоих прав).
  const canOpenStaff =
    data.permissions.includes("people.view_staff") &&
    data.permissions.includes("people.view_staff_details");
  const employees = new Map(data.employees.map((e) => [e.id, e]));
  const accruals = data.accruals.filter(
    (a) => a.business_date === date && a.calculation_snapshot.kind !== "monthly",
  );
  const members = nativeDayMembers(accruals, data.employees);
  // В переходную неделю у смены бывают и отметка Quick Resto, и отметка станции —
  // часы и «на смене» считаем по одной.
  const attendance = withoutDuplicateStationFacts(data.attendance.filter(
    (a) => a.business_date === date && a.status !== "ignored",
  ));
  const shifts = data.plannedShifts.filter(
    (s) =>
      s.published &&
      businessDate(new Date(s.starts_at), data.timezone, data.dayStartHour) === date,
  );
  const marks = data.adjustments.filter(
    (a) =>
      a.business_date === date &&
      !a.deleted_at &&
      (a.kind === "deduction" || a.kind === "warning"),
  );
  const cash: Cashbox[] = data.cashbox.filter((c) => c.business_date === date);

  const plannedFor = (employeeId: string) => {
    const e = employees.get(employeeId);
    return shifts.filter(
      (s) =>
        s.payroll_employee_id === employeeId ||
        (!!e?.local_user_id && s.user_id === e.local_user_id) ||
        attendance.some((a) => a.employee_id === employeeId && a.shift_id === s.id),
    );
  };
  const rowFor = (
    key: string,
    employeeId: string | undefined,
    base: Pick<TeamRow, "name" | "role" | "avatarUrl" | "salary" | "tips" | "issues">,
  ): TeamRow => {
    const planned = employeeId ? plannedFor(employeeId) : [];
    const fact = employeeId ? attendance.filter((a) => a.employee_id === employeeId) : [];
    const factHours = fact.map((a) => hoursBetween(a.starts_at, a.ends_at));
    const planHours = planned.map((s) => {
      const h = hoursBetween(s.starts_at, s.ends_at);
      return h === null ? null : Math.max(0, h - s.break_minutes / 60);
    });
    const pick = fact.length ? factHours : planHours;
    const local = employeeId ? employees.get(employeeId)?.local_user_id : null;
    return {
      key,
      employeeId,
      userId: canOpenStaff && local ? local : undefined,
      ...base,
      planned,
      fact,
      hours: pick.length && pick.every((h) => h !== null) ? pick.reduce((s, h) => s + h!, 0) : null,
      hoursFromPlan: !fact.length && !!planned.length,
      marks: employeeId ? marks.filter((m) => m.employee_id === employeeId) : [],
    };
  };
  const rows: TeamRow[] = members.map((m) =>
    rowFor(m.id, m.employeeId, {
      name: m.name,
      role: m.position ?? m.role ?? (m.employeeId ? employees.get(m.employeeId)?.role_name : null) ?? null,
      avatarUrl: m.avatarUrl,
      salary: m.salary,
      tips: m.tips,
      issues: m.issues,
    }),
  );
  // Кто был в графике или отметился, но без начисления, — тоже в таблице.
  const listed = new Set(members.map((m) => m.employeeId).filter(Boolean));
  const extra = new Set([
    ...attendance.map((a) => a.employee_id),
    ...shifts.map(
      (s) =>
        s.payroll_employee_id ??
        data.employees.find((e) => e.local_user_id && e.local_user_id === s.user_id)?.id ??
        null,
    ),
  ]);
  for (const id of extra) {
    if (!id || listed.has(id)) continue;
    const e = employees.get(id);
    if (!e) continue;
    rows.push(
      rowFor(`extra:${id}`, id, {
        name: e.name,
        role: e.role_name,
        avatarUrl: e.avatar_url,
        salary: null,
        tips: null,
        issues: ["Начисления за этот день нет"],
      }),
    );
  }

  const time = (iso: string | null) =>
    iso
      ? new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: data.timezone }).format(new Date(iso))
      : "…";
  const salary = memberTotal(members, "salary");
  const tips = memberTotal(members, "tips");
  const share = salary !== null && turnover ? Math.round((salary / turnover) * 1000) / 10 : null;
  const onShift = rows.filter((r) => r.fact.length).length;
  const deductions = marks.filter((m) => m.kind === "deduction");
  const warnings = marks.filter((m) => m.kind === "warning");
  const hoursTotal = rows.every((r) => r.hours !== null)
    ? rows.reduce((s, r) => s + (r.hours ?? 0), 0)
    : null;

  const posted = cash.length > 0 && cash.every((c) => c.state === "posted" || c.state === "cancelled");
  const tipsHint = !cash.length
    ? "выдачи из кассы нет"
    : posted
      ? "выданы из кассы"
      : "выдача не учтена";

  const markBadges = (r: TeamRow) => {
    const items: ReactNode[] = r.marks.map((m) =>
      m.kind === "warning" ? (
        <StatusBadge key={m.id} tone="warning" tip={m.reason || undefined}>
          Предупреждение
        </StatusBadge>
      ) : (
        <StatusBadge key={m.id} tone="warning" tip={m.reason || undefined}>
          Штраф <Money value={Number(m.amount)} />
        </StatusBadge>
      ),
    );
    const attention = r.fact.find((a) => !["confirmed", "ignored"].includes(a.status));
    if (r.issues.length || attention)
      items.push(
        <StatusBadge
          key="issues"
          tone="warning"
          tip={[...r.issues, attention?.issue].filter(Boolean).join("; ") || undefined}
        >
          Нужна проверка
        </StatusBadge>,
      );
    if (!r.fact.length && r.planned.length)
      items.push(
        <StatusBadge key="nofact" tone="neutral" tip="Часы взяты из графика">
          Нет отметки
        </StatusBadge>,
      );
    return items.length ? <span className="inline-flex flex-wrap justify-end gap-1.5 sm:justify-start">{items}</span> : <span className="text-muted-foreground">—</span>;
  };

  const settings = data.settings;
  const open = cash.filter((c) => ["review", "ready"].includes(c.state));
  const autoBank =
    open.map((c) => settings?.cashbox_accounts[String(c.kkm_id)]).find(Boolean) ??
    Object.values(settings?.cashbox_accounts ?? {})[0] ??
    "";
  const autoCategory = settings?.tip_category_id ?? "";
  const bank = autoBank || bankPick;
  const category = autoCategory || categoryPick;
  const cashTotal = open.reduce((s, c) => s + Number(c.amount), 0);
  const match = tipMatch(
    accruals.filter((a) => a.tips > 0),
    cashTotal,
    Number(settings?.tip_tolerance ?? 0),
  );
  const needsReason = open.length > 0 && (!match.matches || open.some((c) => c.recognition === "ambiguous"));
  const canPay = data.permissions.includes("payroll.pay") && open.length > 0;
  const bankName = data.banks.find((b) => b.id === bank)?.name;
  const categoryName = data.categories.find((c) => c.id === category)?.name;

  return (
    <div className="space-y-5">
      <MetricStrip label="Итоги команды за смену">
        <Metric
          primary
          label="Начислено команде"
          value={<AnimatedMoney value={salary} />}
          hint={share === null ? undefined : `${new Intl.NumberFormat("ru-RU").format(share)} % от оборота`}
        />
        <Metric label="Чаевые" value={<AnimatedMoney value={tips} />} hint={tipsHint} />
        <Metric
          label="На смене"
          value={attendance.length ? onShift : "—"}
          hint={
            attendance.length
              ? `по графику ${shifts.length}`
              : `отметок нет · по графику ${shifts.length}`
          }
        />
        <Metric
          label="Штрафы и предупреждения"
          value={`${deductions.length} · ${warnings.length}`}
          hint={marks[0]?.reason || (marks.length ? undefined : "нет")}
        />
      </MetricStrip>

      <CardSection title="Сотрудники" flush>
        {rows.length ? (
          <CardTable
            label="Сотрудники смены"
            rows={rows}
            rowKey={(r) => r.key}
            columns={[
              {
                key: "name",
                label: "Сотрудник",
                title: true,
                cell: (r) => (
                  <PayrollEmployeeCell
                    name={r.name}
                    role={r.role}
                    avatarUrl={r.avatarUrl}
                    tone={r.employeeId ? employees.get(r.employeeId)?.department_color : null}
                    href={r.userId ? `/people/staff/${r.userId}` : undefined}
                  />
                ),
              },
              {
                key: "plan",
                label: "По графику",
                cell: (r) =>
                  r.planned.length ? (
                    <span className="tabular-nums">
                      {r.planned.map((s) => `${time(s.starts_at)}–${time(s.ends_at)}`).join(", ")}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  ),
              },
              {
                key: "fact",
                label: "Факт",
                cell: (r) =>
                  r.fact.length ? (
                    <span className="tabular-nums">
                      {r.fact.map((a) => `${time(a.starts_at)}–${time(a.ends_at)}`).join(", ")}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">нет отметки</span>
                  ),
              },
              {
                key: "hours",
                label: "Часы",
                numeric: true,
                cell: (r) => (
                  <span data-tip={r.hoursFromPlan ? "По графику" : undefined}>{hoursLabel(r.hours)}</span>
                ),
              },
              {
                key: "salary",
                label: "Зарплата",
                numeric: true,
                cell: (r) =>
                  r.employeeId && r.salary !== null ? (
                    <Link
                      href={`/people/payroll/${r.employeeId}?month=${date.slice(0, 7)}`}
                      className="transition-colors hover:text-brand"
                      data-tip="Расчёт сотрудника"
                    >
                      <Money value={r.salary} />
                    </Link>
                  ) : (
                    <Money value={r.salary} />
                  ),
              },
              {
                key: "tips",
                label: "Чаевые",
                numeric: true,
                cell: (r) => <Money value={r.tips} />,
              },
              { key: "marks", label: "Отметки", cell: markBadges },
            ]}
            footer={{
              name: `Итого · ${countRu(rows.length, "человек", "человека", "человек")}`,
              hours: hoursLabel(hoursTotal),
              salary: <Money value={salary} />,
              tips: <Money value={tips} />,
            }}
          />
        ) : (
          <p className="px-5 pb-5 text-sm text-muted-foreground">
            Начисления за этот день ещё не загружены
          </p>
        )}
      </CardSection>

      {cash.length > 0 && (
        <section className="space-y-4 rounded-[14px] border bg-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <h2 className="text-base font-semibold">Выдача чаевых</h2>
              <p className="text-sm text-muted-foreground">
                {cash
                  .map((c) => `Изъятие ${docNumber(c.external_id)} · ${formatRub(Number(c.amount), { fraction: "auto" })}`)
                  .join(", ")}
                {categoryName ? ` · расход «${categoryName}»` : ""}
                {bankName ? ` · ${bankName}` : ""}
              </p>
            </div>
            <span className="flex flex-wrap gap-1.5">
              {cash.map((c) => (
                <StatusBadge
                  key={c.id}
                  tone={c.state === "posted" ? "success" : c.state === "cancelled" ? "neutral" : "warning"}
                >
                  {c.state === "posted"
                    ? "Учтена"
                    : c.state === "cancelled"
                      ? "Отменена"
                      : c.recognition === "ambiguous"
                        ? "Неоднозначный комментарий"
                        : "Не учтена"}
                </StatusBadge>
              ))}
            </span>
          </div>
          {cash.some((c) => c.source_error) && (
            <p className="text-sm text-amber-700 dark:text-amber-400">
              Источник изменил проведённую инкассацию. Нужна отдельная сверка.
            </p>
          )}
          {open.length > 0 && !match.matches && accruals.length > 0 && (
            <p className="text-sm text-amber-700 dark:text-amber-400">
              Начислено чаевых <Money value={match.total} />, выдано из кассы{" "}
              <Money value={cashTotal} />: разница <Money value={match.difference} />
            </p>
          )}
          {canPay && (
            <div className="grid gap-4 sm:grid-cols-2">
              {!autoBank && (
                <Field id="tips-bank" label="Счёт списания" hint="В настройках зарплаты счёт кассы не выбран">
                  {(control) => (
                    <OptionSelect
                      id={control.id}
                      className={selectClass}
                      aria-label="Счёт выдачи чаевых"
                      value={bankPick}
                      onValueChange={setBankPick}
                      placeholder="Выберите счёт"
                      options={data.banks.map((b) => ({ value: b.id, label: b.name }))}
                    />
                  )}
                </Field>
              )}
              {!autoCategory && (
                <Field id="tips-category" label="Статья расхода" hint="В настройках зарплаты статья чаевых не выбрана">
                  {(control) => (
                    <OptionSelect
                      id={control.id}
                      className={selectClass}
                      aria-label="Статья выдачи чаевых"
                      value={categoryPick}
                      onValueChange={setCategoryPick}
                      placeholder="Выберите статью"
                      options={data.categories.map((c) => ({ value: c.id, label: c.name }))}
                    />
                  )}
                </Field>
              )}
              {needsReason && (
                <Field
                  id="tips-reason"
                  label="Причина расхождения"
                  className="sm:col-span-2"
                  hint="Нужна, когда выдача не совпадает с начисленным или комментарий неоднозначный"
                >
                  {(control) => (
                    <Input
                      {...control}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="Например, часть чаевых выдана на следующий день"
                    />
                  )}
                </Field>
              )}
              <div className="sm:col-span-2">
                <Button
                  disabled={busy || !bank || !category || (needsReason && reason.trim().length < 3)}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      unwrapAction(await reconcileTips(date, bank, category, reason));
                      await reload();
                      setReason("");
                      toast.success("Выдача чаевых учтена в финансах");
                    } catch (e) {
                      toast.error(e instanceof Error ? e.message : "Не удалось учесть выдачу");
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  {busy ? "Учитываем…" : "Учесть выдачу"}
                </Button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
