"use client";

import { PersonAvatar } from "@/components/people/person-avatar";
import { Combobox } from "@/components/finance/combobox";
import { PayrollEmployeePicker } from "@/app/(dashboard)/people/payroll/_components/payroll-employee-picker";

import { useEffect, useMemo, useState, useRef, type ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Plus,
  Camera,
  Check,
  MessageCircle,
  Trash2,
  AlertTriangle,
  Gift,
  Coins,
  X,
} from "lucide-react";
import Image from "next/image";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Field } from "@/components/ui/field";
import { AmountInput } from "@/components/finance/amount-input";
import { Switch } from "@/components/ui/switch";
import { PayrollMonthPicker } from "@/app/(dashboard)/people/payroll/_components/payroll-month-picker";
import { DatePicker } from "@/components/ui/date-picker";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { PayrollDetailDialog } from "@/app/(dashboard)/people/payroll/_components/payroll-detail-dialog";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { PayrollEmployeeCell } from "@/app/(dashboard)/people/payroll/_components/payroll-employee-cell";
import { PayrollTable } from "@/app/(dashboard)/people/payroll/_components/payroll-table";
import { TableFilterChip } from "@/components/shared/table";
import {
  createPayrollEntry,
  recordPayrollBonuses,
  updatePayrollEntry,
  deletePayrollEntry,
  commentPayrollEntry,
  loadPayrollEntry,
  reviewPayrollComment,
  uploadPayrollPhoto,
  type PayrollEntryDetail,
} from "@/app/(dashboard)/people/payroll/journal-actions";
import type { Adjustment, PayrollData } from "@/lib/payroll/types";
import { runWithConcurrency } from "@/lib/run-with-concurrency";
import { zonedParts } from "@/lib/sales/time";
import { formatQuantityAmount, signedAmountClass } from "@/lib/format/amount";
import { Money, formatRub } from "@/components/shared/money";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateCell, formatDayMonth, formatDayMonthTime } from "@/lib/format/date";
import { transferMonthLabel } from "@/lib/payroll/transfer-reason";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { unwrapAction } from "@/lib/actions/result";
import { sortEmployees } from "@/lib/people/employee-order";
import { PaymentOperation, usePaymentOperation } from "./payroll-payment-operation";
import style from "./payroll-journal.module.css";
import formStyle from "./payroll-payment-form.module.css";

const kindLabels: Record<string, string> = {
  allowance: "Надбавка за месяц",
  bonus: "Премия",
  deduction: "Штраф",
  // Удержание по недостаче, которое ставит расчёт инвентаризации (origin inventory_deduction).
  inventory: "Недостача",
  warning: "Предупреждение",
  food: "Питание",
  correction: "Корректировка",
  knowledge: "Знания",
  experience: "Стаж",
};
/** Что удаляем — для заголовка и кнопки подтверждения («Удалить штраф»). */
const deleteObjects: Record<string, string> = {
  allowance: "надбавку",
  bonus: "премию",
  deduction: "штраф",
  inventory: "удержание за недостачу",
  warning: "предупреждение",
  correction: "корректировку",
};
/** Записи, которые можно править, и заголовок формы правки (существительное). */
const editTitles: Record<string, string> = {
  allowance: "Редактирование надбавки",
  bonus: "Редактирование премии",
  deduction: "Редактирование штрафа",
  warning: "Редактирование предупреждения",
};
const labels = {
  date: "Дата",
  employee: "Сотрудник",
  kind: "Тип",
  reason: "Основание",
  status: "Статус",
  amount: "Сумма",
};
/** Бонусы Quick Resto — баллы, не рубли: «+150 б.», «−20 б.». */
const bonusPoints = (n: number, signed = true) =>
  `${signed ? (n > 0 ? "+" : n < 0 ? "−" : "") : n < 0 ? "−" : ""}${formatQuantityAmount(Math.abs(n), 2)} б.`;
/** Надбавка — за месяц («ноябрь 2026»), остальные записи — за день. */
const entryDate = (r: Adjustment, format: (day: string) => string | null) =>
  r.kind === "allowance" ? transferMonthLabel(r.business_date.slice(0, 10)) : (format(r.business_date.slice(0, 10)) ?? "—");
/** Заготовка истории и комментариев, пока запись читается. */
const RecordsSkeleton = ({ label }: { label: string }) => (
  <div role="status" aria-label={label} className="space-y-4">
    {Array.from({ length: 3 }, (_, i) => (
      <div key={i} className="space-y-2">
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-3.5 w-28" />
      </div>
    ))}
  </div>
);
/** Статус записи в журнале: куда она ушла — в зарплату, в бонусы Quick Resto — и что с ней сейчас. */
type EntryStatus = { label: string; tone: StatusTone; tip: string };
/** Короткая метка — столбец узкий; пояснение — в подсказке при наведении. */
const entryStatus = (r: Adjustment): EntryStatus =>
  r.deleted_at
    ? { label: "Удалено", tone: "neutral", tip: "Запись удалена и не учитывается" }
    : r.bonus_return === "review"
      ? { label: "Сверка", tone: "danger", tip: "Возврат бонусов не подтвердился. Нужна сверка с историей Quick Resto" }
      : r.bonus_return
        ? { label: "Возврат", tone: "warning", tip: "Возвращаем бонусы в Quick Resto. Запись удалится после подтверждения" }
        : r.medium === "bonus"
          ? r.external_state === "done"
            ? { label: "В бонусах", tone: "success", tip: "Бонусы проведены в Quick Resto" }
            : r.origin === "lateness" && r.external_state === "review"
              ? { label: "Нет баланса", tone: "warning", tip: "Нужен бонусный баланс сотрудника" }
              : { label: "В очереди", tone: "info", tip: "Бонусы ещё не отправлены в Quick Resto" }
          : r.kind === "warning"
            ? { label: "Учтено", tone: "neutral", tip: "Предупреждение учтено, без удержания" }
            : r.approved
              ? { label: "В зарплате", tone: "success", tip: "Учтено в расчёте зарплаты" }
              : { label: "Прежняя", tone: "neutral", tip: "Запись из прежнего учёта" };
/** Сумма записи со знаком; копейки — только в карточке записи (`fraction`). */
const entryAmount = (r: Adjustment, fraction = false): ReactNode => {
  if (r.kind === "warning") return <Money value={null} />;
  const value = Number(r.amount);
  if (r.medium === "bonus")
    return (
      <span className={`whitespace-nowrap tabular-nums ${signedAmountClass(value)}`}>
        {bonusPoints(value)}
      </span>
    );
  return <Money value={value} signed fraction={fraction} />;
};
/** То же строкой — для удалённой записи, которая показывается серой и зачёркнутой. */
const entryAmountText = (r: Adjustment) =>
  r.kind === "warning"
    ? "—"
    : r.medium === "bonus"
      ? bonusPoints(Number(r.amount))
      : formatRub(Number(r.amount), { signed: true });


export function PayrollEntryMenuItems({onSelect}: {onSelect:(kind:"deduction" | "allowance")=>void}) {
  return <><DropdownMenuItem onSelect={() => onSelect("deduction")}>Премия / штраф</DropdownMenuItem><DropdownMenuItem onSelect={() => onSelect("allowance")}>Надбавка за месяц</DropdownMenuItem></>;
}

export function PayrollJournal({
  data,
  month,
  query,
  onQuery,
  onChange,
  actions,
  toolbarTargetId = "payroll-workspace-controls",
  employeeId,
  drawerOnly = false,
  openId,
  onOpenIdChange,
}: {
  data: PayrollData;
  month: string;
  query?: string;
  onQuery?: (q: string) => void;
  onChange: () => Promise<void>;
  actions?: ReactNode;
  toolbarTargetId?: string;
  employeeId?: string;
  /** Только панель записи, без таблицы: её открывает расчётный лист сотрудника. */
  drawerOnly?: boolean;
  /** Открытая запись, когда ею управляет родитель. */
  openId?: string | null;
  onOpenIdChange?: (id: string | null) => void;
}) {
  const searchParams = useSearchParams();
  // Ссылка из уведомления или с главной: `entry` — запись, `view=comments` — сразу её
  // комментарии, `comments=open` — журнал только с теми, что ждут ответа.
  const linkedEntry = drawerOnly ? null : searchParams.get("entry");
  const linkedComments = searchParams.get("view") === "comments";
  const [kind, setKind] = useState("all"),
    [employee, setEmployee] = useState("all"),
    [showDeleted, setShowDeleted] = useState(false),
    [onlyOpen, setOnlyOpen] = useState(!drawerOnly && searchParams.get("comments") === "open");
  const [createKind, setCreateKind] = useState<"deduction" | "allowance">("deduction");
  const [creating, setCreating] = useState(false),
    [ownSelectedId, setOwnSelectedId] = useState<string | null>(null);
  const selectedId = openId !== undefined ? openId : ownSelectedId;
  const setSelectedId = (id: string | null) => {
    if (onOpenIdChange) return onOpenIdChange(id);
    setOwnSelectedId(id);
    // Карточку, открытую по ссылке, закрыли: без чистки адреса её снова откроет автообновление.
    const url = new URL(window.location.href);
    if (id || !url.searchParams.has("entry")) return;
    url.searchParams.delete("entry");
    url.searchParams.delete("view");
    window.history.replaceState(null, "", url);
  };
  const [detail, setDetail] = useState<PayrollEntryDetail | null>(null),
    [error, setError] = useState("");
  const [busy, setBusy] = useState(false),
    [comment, setComment] = useState(""),
    [deleting, setDeleting] = useState(false),
    [deleteReason, setDeleteReason] = useState(""),
    [deleteError, setDeleteError] = useState("");
  const [photoPreview, setPhotoPreview] = useState<{url:string;name:string} | null>(null);
  const [editing, setEditing] = useState(false);
  const [editAmount, setEditAmount] = useState<number | null>(null);
  const [editReason, setEditReason] = useState("");
  const [editError, setEditError] = useState("");
  const [editExpected, setEditExpected] = useState({amount:0,reason:""});
  const [detailTab, setDetailTab] = useState("details");
  const selection = useRef(selectedId);
  selection.current = selectedId;
  const selected = data.adjustments.find((a) => a.id === selectedId);
  const paidBonuses = useMemo(() => new Set(
    data.payments.flatMap((payment) =>
      payment.state === "posted" && payment.bonus_adjustment_id
        ? [payment.bonus_adjustment_id]
        : [],
    ),
  ), [data.payments]);
  const opensComments = useRef(false);
  opensComments.current = !!selected?.open_comment || (linkedComments && !!selectedId && selectedId === linkedEntry);
  const selectedPaid = !!selected && paidBonuses.has(selected.id);
  // Выплата премии: из неё берутся счёт списания и состояние отправки в Adesk.
  const selectedPayment = selected
    ? data.payments.find((p) => p.state === "posted" && p.bonus_adjustment_id === selected.id)
    : undefined;
  const operationId = data.permissions.includes("payroll.view")
    ? (selectedPayment?.transaction_id ?? null)
    : null;
  const operation = usePaymentOperation(operationId);
  const canWrite = data.permissions.includes("payroll.review");
  // Ответили или отметили рассмотренным — метка уходит сразу, не дожидаясь перечитывания списка.
  const [settledComment, setSettledComment] = useState<string | null>(null);
  const openComment =
    canWrite && selected?.open_comment !== settledComment ? selected?.open_comment : undefined;
  const entryLive = canWrite && !!selected && !selected.deleted_at;
  const canEditSelected = entryLive && Object.hasOwn(editTitles, selected.kind);
  /** Запись проведена бонусами Quick Resto: удаление сначала возвращает бонусы. */
  const selectedBonusDone =
    !!selected && selected.medium === "bonus" && selected.external_state === "done";
  // Возврат бонусов, поставленный при удалении, ещё не закончен.
  const bonusReturn =
    selected && !selected.deleted_at && detail?.bonusReturn && !["done", "cancelled"].includes(detail.bonusReturn.state)
      ? detail.bonusReturn
      : null;
  const canDeleteSelected = entryLive && !selectedPaid && !bonusReturn;
  const editAmountLocked =
    !!selected &&
    (selectedPaid ||
      (selected.external_state === "done" && selected.medium === "bonus"));
  const editValid =
    !!selected &&
    editReason.trim().length >= 3 &&
    (selected.kind === "warning" || (editAmount ?? 0) > 0);
  const startEdit = () => {
    if (!selected) return;
    setDeleting(false);
    setEditError("");
    setEditAmount(Math.abs(Number(selected.amount)));
    setEditReason(selected.reason);
    setEditExpected({ amount: Number(selected.amount), reason: selected.reason });
    setEditing(true);
  };
  const saveEdit = async () => {
    if (!selected || busy || !editValid) return;
    setBusy(true);
    setEditError("");
    try {
      unwrapAction(await updatePayrollEntry({
        id: selected.id,
        amount: selected.kind === "warning" ? 0 : (editAmount ?? 0),
        reason: editReason,
        expected_amount: editExpected.amount,
        expected_reason: editExpected.reason,
      }));
    } catch (e) {
      // Ошибка сохранения остаётся в панели, ввод не теряется.
      setEditError(e instanceof Error ? e.message : "Не удалось сохранить");
      setBusy(false);
      return;
    }
    setEditing(false);
    setDetailTab("details");
    toast.success("Запись изменена");
    try {
      await onChange();
      await reloadDetail();
    } catch {
      // Список обновится при следующем автообновлении.
    } finally {
      setBusy(false);
    }
  };
  /** Список перечитываем в фоне: он тяжёлый, а карточку в это время можно закрывать. */
  const settleComment = () => {
    if (openComment) setSettledComment(openComment);
    onChange().catch(() => {
      // Список обновится при следующем автообновлении.
    });
  };
  const reloadDetail = async () => {
    if (!selectedId) return;
    const next = unwrapAction(await loadPayrollEntry(selectedId));
    if (selection.current === selectedId) setDetail(next);
  };
  useEffect(() => {
    setDetail(null);
    setError("");
    setComment("");
    setDeleting(false);
    setEditing(false);
    // Есть вопрос без ответа или пришли по ссылке на комментарий — открываем сразу комментарии.
    setDetailTab(opensComments.current ? "comments" : "details");
    if (!selectedId) return;
    let live = true;
    const load = () =>
      loadPayrollEntry(selectedId)
        .then(unwrapAction)
        .then((d) => {
          if (live) {
            setDetail(d);
            setError("");
          }
        })
        .catch((e) => {
          if (live) setError(e.message);
        });
    void load();
    const timer = setInterval(() => {
      void load();
    }, 15000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [selectedId]);
  useEffect(() => {
    if (linkedEntry && data.adjustments.some((a) => a.id === linkedEntry)) setOwnSelectedId(linkedEntry);
  }, [data.adjustments, linkedEntry]);
  const rows = data.adjustments.filter(
    (a) =>
      a.business_date.startsWith(month.slice(0, 7)) &&
      (!employeeId || a.employee_id === employeeId) &&
      (employee === "all" || a.employee_id === employee) &&
      (kind === "all" || a.kind === kind) &&
      (!onlyOpen || !!a.open_comment) &&
      (showDeleted || !a.deleted_at),
  );
  const columns = useMemo<ColumnDef<Adjustment>[]>(
    () =>
      Object.entries(labels).map(([id, label]) => ({
        id,
        header: label,
        accessorFn: (r) =>
          id === "date"
            ? r.business_date
            : id === "employee"
              ? (data.employees.find((e) => e.id === r.employee_id)?.name ??
                "Сотрудник")
              : id === "kind"
                ? (kindLabels[r.kind] ?? r.kind)
                : id === "status"
                  ? entryStatus(r).label
                  : r[id as "amount" | "reason"],
        cell: ({ row }) => {
          const r = row.original;
          if (id === "date") return entryDate(r, (day) => formatDateCell(day));
          if (id === "employee") {
            const e = data.employees.find((e) => e.id === r.employee_id);
            return (
              <PayrollEmployeeCell name={e?.name ?? "Сотрудник"} role={e?.role_name} avatarUrl={e?.avatar_url} tone={e?.department_color} href={e ? `/people/payroll/${e.id}?month=${month.slice(0, 7)}` : undefined} />
            );
          }
          if (id === "kind")
            return (
              <span className={style.kind}>
                {r.kind === "warning" ? (
                  <AlertTriangle size={14} />
                ) : r.kind === "bonus" ? (
                  <Gift size={14} />
                ) : (
                  <Coins size={14} />
                )}{" "}
                {kindLabels[r.kind] ?? r.kind}
                {paidBonuses.has(r.id) && <StatusBadge tone="success">Выплачена</StatusBadge>}
              </span>
            );
          if (id === "amount")
            return r.deleted_at ? (
              <span className={`${style.deleted} whitespace-nowrap tabular-nums`}>
                {entryAmountText(r)}
              </span>
            ) : (
              entryAmount(r)
            );
          if (id === "status") {
            const status = entryStatus(r);
            return <span className="inline-flex" data-tip={status.tip}><StatusBadge tone={status.tone} className="whitespace-nowrap">{status.label}</StatusBadge></span>;
          }
          if (r.deleted_at) return <span className="line-clamp-2 min-w-0 text-muted-foreground line-through" data-tip={r.reason}>{r.reason}</span>;
          const reason = <span className="line-clamp-2" data-tip={r.reason}>{r.reason}</span>;
          if (!r.open_comment) return reason;
          return (
            <span className="flex min-w-0 flex-col items-start gap-1">
              {reason}
              <span className="inline-flex" data-tip="Сотрудник оставил комментарий, на него ещё не ответили"><StatusBadge tone="warning" className="whitespace-nowrap">Ждёт ответа</StatusBadge></span>
            </span>
          );
        },
      })),
    [data.employees, paidBonuses, month],
  );
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось сохранить");
    } finally {
      setBusy(false);
    }
  };
  // Удаление записи — только через диалог с причиной; ошибка сервера остаётся в диалоге.
  const deleteObject = selected ? (deleteObjects[selected.kind] ?? "запись") : "запись";
  const confirmDelete = async () => {
    if (!selected) return;
    setBusy(true);
    setDeleteError("");
    let queued = false;
    try {
      queued = unwrapAction(await deletePayrollEntry(selected.id, deleteReason)).bonusReturnQueued;
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : "Не удалось удалить запись");
      setBusy(false);
      return;
    }
    setDeleting(false);
    toast.success(queued
      ? "Возврат бонусов отправлен в Quick Resto. Запись удалится, когда Quick Resto его подтвердит"
      : "Запись удалена");
    try {
      await onChange();
      await reloadDetail();
    } catch {
      // Список обновится при следующем автообновлении.
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {!drawerOnly && <>
      <PayrollTable
        // Ключ сохранённых настроек столбцов: остался от прежнего названия
        // экрана, менять нельзя — у всех сбросятся порядок и ширина столбцов.
        id={
          employeeId
            ? `payroll-employee-journal-${employeeId}`
            : "payroll-concept-journal"
        }
        label="Начисления и удержания"
        rows={rows}
        columns={columns}
        labels={labels}
        numeric={["amount"]}
        defaultSort="date"
        defaultSortDesc
        toolbarTargetId={toolbarTargetId}
        externalSearch={{ value: query ?? "", onChange: onQuery ?? (() => {}) }}
        searchText={(r) =>
          `${data.employees.find((e) => e.id === r.employee_id)?.name} ${r.reason} ${kindLabels[r.kind]}`
        }
        onRow={(r) => setSelectedId(r.id)}
        mobileDate={(r) => r.business_date}
        mobileRow={(r) => {
          const e = data.employees.find((x) => x.id === r.employee_id);
          const status = entryStatus(r);
          return {
            media: employeeId ? undefined : <PersonAvatar src={e?.avatar_url} name={e?.name ?? "Сотрудник"} tone={e?.department_color} />,
            title: employeeId ? (kindLabels[r.kind] ?? r.kind) : (e?.name ?? "Сотрудник"),
            value: r.deleted_at ? (
              <span className="font-normal text-muted-foreground line-through">{entryAmountText(r)}</span>
            ) : (
              entryAmount(r)
            ),
            meta: [
              employeeId ? null : (kindLabels[r.kind] ?? r.kind),
              r.reason ? <span className="line-clamp-2">{r.reason}</span> : null,
              paidBonuses.has(r.id) ? "выплачена" : null,
            ],
            status: r.open_comment
              ? <StatusBadge tone="warning">Ждёт ответа</StatusBadge>
              : status.tone === "success" ? null : <StatusBadge tone={status.tone}>{status.label}</StatusBadge>,
          };
        }}
        actions={
          <>
            {actions}
            {canWrite && (
              <DropdownMenu><DropdownMenuTrigger asChild><Button size="sm"><Plus size={16}/>Добавить запись</Button></DropdownMenuTrigger><DropdownMenuContent align="end"><PayrollEntryMenuItems onSelect={(kind) => {setCreateKind(kind);setCreating(true);}}/></DropdownMenuContent></DropdownMenu>
            )}
          </>
        }
        filters={{
          active: kind !== "all" || employee !== "all" || showDeleted || onlyOpen,
          onReset: () => {
            setKind("all");
            setEmployee("all");
            setShowDeleted(false);
            setOnlyOpen(false);
          },
          chips: (
            <>
              {!employeeId && (
                <TableFilterChip
                  label="Сотрудник"
                  value={employee === "all" ? "" : employee}
                  onChange={(v) => setEmployee(v || "all")}
                  options={[
                    { value: "", label: "Все сотрудники" },
                    ...sortEmployees(data.employees).map((e) => ({ value: e.id, label: e.name })),
                  ]}
                />
              )}
              <TableFilterChip
                label="Тип записи"
                value={kind === "all" ? "" : kind}
                onChange={(v) => setKind(v || "all")}
                options={[
                  { value: "", label: "Все записи" },
                  ...Object.entries(kindLabels).map(([id, name]) => ({
                    value: id,
                    label: name,
                  })),
                ]}
              />
              {(canWrite || onlyOpen) && (
                <TableFilterChip
                  label="Комментарии"
                  value={onlyOpen ? "open" : ""}
                  onChange={(v) => setOnlyOpen(v === "open")}
                  options={[
                    { value: "", label: "Все записи" },
                    { value: "open", label: "Ждут ответа" },
                  ]}
                />
              )}
              <TableFilterChip
                label="Удалённые"
                value={showDeleted ? "shown" : ""}
                onChange={(v) => setShowDeleted(v === "shown")}
                options={[
                  { value: "", label: "Скрывать удалённые" },
                  { value: "shown", label: "Показывать удалённые" },
                ]}
              />
            </>
          ),
        }}
      />
      <PayrollEntryForm
        initialKind={createKind}
        open={creating}
        onOpenChange={setCreating}
        data={data}
        month={month}
        employeeId={employeeId}
        onCreated={async (ids) => {
          await onChange();
          if (ids.length === 1) setSelectedId(ids[0]);
        }}
      />
      </>}
      <PayrollDetailDialog
        open={Boolean(selected)}
        onOpenChange={(open) => { if (!open && !busy) setSelectedId(null); }}
        title={selected ? (editing ? (editTitles[selected.kind] ?? "Редактирование записи") : (kindLabels[selected.kind] ?? "Запись")) : "Запись"}
        description={selected ? entryDate(selected, (day) => formatDayMonth(day)) : ""}
        employee={selected ? (() => { const e = data.employees.find((e) => e.id === selected.employee_id); return {name:e?.name ?? "Сотрудник", role:e?.role_name, avatarUrl:e?.avatar_url, tone:e?.department_color}; })() : undefined}
        amount={selected && !editing ? entryAmount(selected, true) : undefined}
        amountLabel={selected?.kind === "warning" ? "Без денежного удержания" : selected?.kind === "allowance" ? "Надбавка за месяц" : selected?.kind === "bonus" ? "Сумма премии" : selected?.kind === "correction" ? "Сумма корректировки" : "Сумма удержания"}
        status={selected && (selected.deleted_at || selectedPaid || detail?.notification || bonusReturn) ? <span className="flex flex-wrap items-center justify-end gap-2">
          {selected.deleted_at && <StatusBadge>Удалено</StatusBadge>}
          {bonusReturn && <span className="inline-flex" data-tip={bonusReturn.message ?? undefined}>
            <StatusBadge tone="warning">{bonusReturn.state === "review" ? "Сверка возврата" : "Возвращаем бонусы"}</StatusBadge>
          </span>}
          {selectedPaid && <StatusBadge tone="success">Выплачена</StatusBadge>}
          {!selected.deleted_at && detail?.notification && <span
            className="inline-flex"
            data-tip={detail.notification.last_error ?? undefined}
          ><StatusBadge tone="warning">{detail.notification.final ? "Не будет отправлено" : "Не отправлено в чат"}</StatusBadge></span>}
        </span> : undefined}
        // Действия — только в подвале (DS «Боковая панель»): в просмотре
        // слева удаление, справа «Изменить»; в правке — «Отмена» и «Сохранить».
        // Без единой кнопки подвал не рисуем. У кнопок свои `key`: иначе
        // React переиспользует «Изменить» как «Сохранить» (type="submit"), и
        // тот же клик мышью сразу отправляет форму правки.
        footer={selected && editing ? (
          <>
            <Button key="cancel" variant="outline" disabled={busy} onClick={() => { setEditing(false); setEditError(""); }}>Отмена</Button>
            <Button key="save" type="submit" form="payroll-entry-edit" disabled={busy || !editValid} className="min-w-28">
              {busy ? "Сохраняем…" : "Сохранить"}
            </Button>
          </>
        ) : canEditSelected || canDeleteSelected ? (
          <>
            {canDeleteSelected && (
              <Button
                key="delete"
                variant="ghost"
                size="icon"
                className="mr-auto text-destructive hover:text-destructive"
                disabled={busy}
                aria-label={`Удалить ${deleteObject}`}
                data-tip={`Удалить ${deleteObject}`}
                onClick={() => { setDeleteReason(""); setDeleteError(""); setDeleting(true); }}
              >
                <Trash2 className="size-4" />
              </Button>
            )}
            {canEditSelected && <Button key="edit" disabled={busy} onClick={startEdit}>Изменить</Button>}
          </>
        ) : undefined}
      >
        {selected && editing && (
          <form
            id="payroll-entry-edit"
            className="flex flex-col gap-5"
            onSubmit={(event) => { event.preventDefault(); void saveEdit(); }}
          >
            {selected.kind !== "warning" && (
              <Field
                id="edit-payroll-amount"
                label="Сумма"
                required
                hint={selectedPaid ? "Сумму выплаченной премии можно изменить после отмены выплаты в разделе «Выплаты»" : editAmountLocked ? "Бонусная операция уже проведена, сумму изменить нельзя" : undefined}
              >
                {(control) => (
                  <AmountInput
                    id={control.id}
                    value={editAmount}
                    onChange={setEditAmount}
                    currency={selected.medium === "bonus" ? "б." : "RUB"}
                    disabled={busy || editAmountLocked}
                  />
                )}
              </Field>
            )}
            <Field id="edit-payroll-reason" label="Основание" required>
              {(control) => (
                <Textarea {...control} value={editReason} onChange={(e) => setEditReason(e.target.value)} maxLength={4000} disabled={busy}/>
              )}
            </Field>
            {editError && <p role="alert" className="text-sm text-destructive">{editError}</p>}
          </form>
        )}
        {selected && !editing && (
          <div className="space-y-6">
            <Tabs value={detailTab} onValueChange={setDetailTab}>
              <TabsList>
                <TabsTrigger value="details">Детали</TabsTrigger>
                <TabsTrigger value="comments">
                  Комментарии{" "}
                  {detail?.comments.length ? `· ${detail.comments.length}` : ""}
                </TabsTrigger>
                <TabsTrigger value="history">История</TabsTrigger>
              </TabsList>
              {error && (
                <p className="mt-4 text-sm text-destructive">{error}</p>
              )}
              <TabsContent value="details" className="space-y-4">
                {selectedPaid && canWrite && <p className="text-xs text-muted-foreground">
                  Чтобы изменить сумму или удалить премию, сначала отмените её в разделе «Выплаты».
                </p>}
                <p className="text-sm leading-relaxed whitespace-pre-wrap">{selected.reason}</p>
                {operationId && <PaymentOperation
                  details={operation.details}
                  error={operation.error}
                  transactionId={operationId}
                  posted
                  sync={data.adeskSync?.find((x) => x.payment_id === selectedPayment?.id)}
                  canRetry={data.permissions.includes("payroll.pay")}
                  timeZone={data.timezone}
                />}
            {selected.kind === "warning" && (
              <p className="text-sm text-muted-foreground">
                Предупреждений за месяц:{" "}
                {
                  data.adjustments.filter(
                    (a) =>
                      a.employee_id === selected.employee_id &&
                      a.business_date.slice(0, 7) ===
                        selected.business_date.slice(0, 7) &&
                      a.kind === "warning" &&
                      !a.deleted_at,
                  ).length
                }
              </p>
            )}
            {selected.medium === "bonus" &&
              selected.external_state !== "done" && (
                <p className={style.parallel}>
                  Результат бонусной операции ещё не подтверждён.
                  Изменения состояния бонусной операции сохраняются в истории записи.
                </p>
              )}
                {!detail && !error ? (
                  <section role="status" aria-label="Загружаем фотографии" className="border-t pt-4">
                    <Skeleton className="h-12 w-full rounded-lg" />
                  </section>
                ) : (
                  <section className="space-y-3 border-t pt-4">{Boolean(detail?.photos.length) && <h3 className="text-xs font-medium text-muted-foreground">Фотографии</h3>}

                  <div className={detail?.photos.length ? style.photos : undefined}>
                    {detail?.photos.map((p) => (
                      <button type="button" key={p.id} aria-label={`Открыть фотографию ${p.name}`} onClick={() => setPhotoPreview(p)}>
                        <Image
                          src={p.url}
                          alt={p.name}
                          width={150}
                          height={150}
                          unoptimized
                        />
                      </button>
                    ))}
                  {canWrite && !selected.deleted_at && (
                    <label className={`${style.upload} ${detail?.photos.length ? style.addPhoto : ""}`}>
                      {detail?.photos.length ? <Plus size={24} /> : <><Camera size={17} />Прикрепить фотографию</>}
                      <input
                        type="file"
                        aria-label="Прикрепить фотографию"
                        accept="image/jpeg,image/png,image/webp"
                        disabled={busy}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f)
                            void run(async () => {
                              const form = new FormData();
                              form.set("file", f);
                              unwrapAction(await uploadPayrollPhoto(selected.id, form));
                              await reloadDetail();
                            });
                          e.target.value = "";
                        }}
                      />
                    </label>
                  )}
                  </div>
                  </section>
                )}
              </TabsContent>
              <TabsContent value="history" className="space-y-2">
                {!detail && !error && <RecordsSkeleton label="Загружаем историю" />}
                {detail?.history.map((h) => (
                  <div className={style.history} key={h.id}>
                    <span className={style.historyDot} />
                    <div>
                      <p>
                        <strong>{h.actor_name}</strong> ·{" "}
                        {{
                          created: "Создана запись",
                          imported: "Добавлена из прежнего учёта",
                          deleted: "Удалена запись",
                          updated: "Изменена запись",
                          commented: "Добавлен комментарий",
                          comment_reviewed: "Комментарий рассмотрен",
                          photo_added: "Добавлена фотография",
                          bonus_operation: "Обработка бонусной операции",
                        }[h.action] ?? h.action}
                      </p>
                      {h.action === "bonus_operation" && h.details.operation === "reverse" && <p className="text-muted-foreground">Возврат бонусов при удалении</p>}
                      {h.action === "bonus_operation" && <p className="text-muted-foreground">{({pending:"В очереди",reading:"Проверка баланса",sending:"Отправлена в Quick Resto",done:"Проведена",review:"Нужна сверка",cancelled:"Отменена",money:"Удержано деньгами"} as Record<string,string>)[String(h.details.state)]??"Нужна сверка"}{h.details.message?` · ${String(h.details.message)}`:""}</p>}
                      {h.action === "updated" && h.details.previous_amount != null && Number(h.details.previous_amount) !== Number(h.details.amount) && <p className="text-muted-foreground">Сумма: {h.details.medium === "bonus" ? `${bonusPoints(Number(h.details.previous_amount), false)} → ${bonusPoints(Number(h.details.amount), false)}` : `${formatRub(Number(h.details.previous_amount), { fraction: true })} → ${formatRub(Number(h.details.amount), { fraction: true })}`}</p>}
                      {h.action === "updated" && typeof h.details.previous_reason === "string" && h.details.previous_reason !== h.details.reason && <p className="text-muted-foreground">Основание: {h.details.previous_reason} → {String(h.details.reason)}</p>}
                      {h.details.delete_reason ? (
                        <p>{String(h.details.delete_reason)}</p>
                      ) : null}
                      <time>
                        {(h.details.source_precision === "day" ? formatDayMonth : formatDayMonthTime)(h.created_at, undefined, data.timezone)}
                      </time>
                    </div>
                  </div>
                ))}
              </TabsContent>
              <TabsContent value="comments" className="space-y-5">
                {!detail && !error && <RecordsSkeleton label="Загружаем комментарии" />}
                {detail?.comments.map((c) => (
                  <div key={c.id} className={style.comment}>
                    <div>
                      <strong>{c.author_name}</strong>
                      <time>
                        {formatDayMonthTime(c.created_at, undefined, data.timezone)}
                      </time>
                    </div>
                    <p>{c.body}</p>
                  </div>
                ))}
                {detail && !detail.comments.length && (
                  <p className="text-sm text-muted-foreground">
                    Пока без комментариев
                  </p>
                )}
                {!selected.deleted_at && (
                  <div className="space-y-3">
                    <Textarea
                      aria-label="Комментарий к записи"
                      placeholder="Напишите комментарий"
                      value={comment}
                      onChange={(e) => setComment(e.target.value)}
                      maxLength={4000}
                    />
                    <div className="flex flex-wrap gap-2">
                      <Button
                        disabled={busy || !comment.trim()}
                        onClick={() =>
                          void run(async () => {
                            unwrapAction(await commentPayrollEntry(
                              selected.id,
                              comment,
                              crypto.randomUUID(),
                            ));
                            setComment("");
                            // Ответ закрывает вопрос.
                            settleComment();
                            await reloadDetail();
                          })
                        }
                      >
                        <MessageCircle size={15} />
                        Отправить
                      </Button>
                      {openComment && (
                        <Button
                          variant="outline"
                          disabled={busy}
                          data-tip="Закрыть вопрос без ответа. Сотрудник уведомление не получит"
                          onClick={() =>
                            void run(async () => {
                              unwrapAction(await reviewPayrollComment(openComment));
                              toast.success("Комментарий рассмотрен");
                              settleComment();
                              await reloadDetail();
                            })
                          }
                        >
                          <Check size={15} />
                          Рассмотрено
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </TabsContent>

            </Tabs>
          </div>
        )}
      </PayrollDetailDialog>
      <ConfirmDialog
        open={deleting && Boolean(selected)}
        onOpenChange={(open) => { if (!open) setDeleting(false); }}
        title={`Удалить ${deleteObject}?`}
        description={selectedBonusDone
          ? `Бонусы по этой записи уже проведены в Quick Resto. Sheerly отправит обратную операцию — ${Number(selected?.amount) < 0 ? "вернёт списанные бонусы" : "спишет начисленные бонусы"}, — и запись удалится, когда Quick Resto её подтвердит. Обычно это занимает несколько минут. Причина сохранится в истории записи.`
          : "Запись перестанет учитываться и останется в журнале с отметкой «Удалено»: её видно с фильтром «Показывать удалённые». Причина сохранится в истории записи."}
        confirmLabel={`Удалить ${deleteObject}`}
        pendingLabel="Удаляем…"
        destructive
        busy={busy}
        confirmDisabled={deleteReason.trim().length < 3}
        onConfirm={() => void confirmDelete()}
      >
        <div className="space-y-2">
          <Label htmlFor="delete-entry-reason">Причина удаления</Label>
          <Textarea
            id="delete-entry-reason"
            value={deleteReason}
            onChange={(e) => setDeleteReason(e.target.value)}
            maxLength={1000}
            disabled={busy}
          />
          {deleteError && <p role="alert" className="text-sm text-destructive">{deleteError}</p>}
        </div>
      </ConfirmDialog>
      <Dialog open={Boolean(photoPreview)} onOpenChange={(open) => {if (!open) setPhotoPreview(null);}}>
        <DialogContent className="max-w-3xl">
          <DialogTitle className="pr-8 text-base">Фотография</DialogTitle>
          <DialogDescription className="sr-only">Просмотр прикреплённой фотографии</DialogDescription>
          {photoPreview && <Image src={photoPreview.url} alt={photoPreview.name} width={1200} height={900} unoptimized className="max-h-[75dvh] w-full rounded-lg object-contain"/>}
        </DialogContent>
      </Dialog>
    </>
  );
}

export function PayrollEntryForm({
  open,
  onOpenChange,
  data,
  month,
  employeeId,
  initialKind = "deduction",
  onCreated,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  data: PayrollData;
  month: string;
  employeeId?: string;
  /** Премия открывает ту же форму сразу на вкладке «Премия». */
  initialKind?: "deduction" | "allowance" | "bonus";
  onCreated: (ids: string[]) => Promise<void>;
}) {
  const [kind, setKind] = useState<"bonus" | "deduction" | "warning" | "allowance">(initialKind),
    [medium, setMedium] = useState<"money" | "bonus">("money"),
    [employee, setEmployee] = useState(employeeId ?? ""),
    [date, setDate] = useState(month),
    [amount, setAmount] = useState(""),
    [reason, setReason] = useState(""),
    [files, setFiles] = useState<File[]>([]),
    [busy, setBusy] = useState(false);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [payNow, setPayNow] = useState(false);
  const [bank, setBank] = useState("");
  const [payoutDate, setPayoutDate] = useState("");
  const request = useRef<{ key: string; payload: string } | null>(null);
  const submitting = useRef(false);
  const employees = data.employees.filter((e) => e.active);
  const isBonus = kind === "bonus";
  const selected = employees.filter((e) => Object.hasOwn(amounts, e.id));
  const total = selected.reduce((sum, e) => sum + (Number(amounts[e.id]) || 0), 0);
  const canPayNow = isBonus && medium === "money"
    && data.permissions.includes("payroll.pay")
    && data.permissions.includes("finance.create_transaction");
  const issuing = canPayNow && payNow;
  const valid = !!date && reason.trim().length >= 3 && (isBonus
    ? selected.length > 0 && selected.every((e) => {
      const value = Number(amounts[e.id]);
      return value > 0 && value <= 1e9
        && Math.abs(value * 100 - Math.round(value * 100)) < 0.00001
        && (!issuing || !!e.role_id);
    }) && (!issuing || (!!bank && !!payoutDate))
    : !!employee && (kind === "warning" || Number(amount) > 0));

  useEffect(() => {
    if (open) {
      setKind(initialKind);
      setMedium("money");
      request.current = null;
      setDate(month);
      setEmployee(employeeId ?? "");
      setAmount("");
      setAmounts(employeeId ? { [employeeId]: "" } : {});
      setReason("");
      setFiles([]);
      setPayNow(false);
      setBank("");
      setPayoutDate(zonedParts(new Date(), data.timezone).date);
    }
  }, [open, month, employeeId, initialKind, data.timezone]);

  const changeRecipients = (ids: string[]) =>
    setAmounts((previous) =>
      Object.fromEntries(ids.map((id) => [id, previous[id] ?? ""])),
    );
  const submit = async () => {
    if (submitting.current || !valid) return;
    submitting.current = true;
    setBusy(true);
    try {
      const shared = { date, reason: reason.trim() };
      const bonus = {
        ...shared,
        medium,
        recipients: selected.map((e) => ({ employee_id: e.id, amount: Number(amounts[e.id]) })),
        ...(issuing ? { bank_account_id: bank, payout_date: payoutDate } : {}),
      };
      const single = {
        ...shared, kind, employee_id: employee,
        medium: kind === "warning" ? "none" as const : kind === "allowance" ? "money" as const : medium,
        amount: kind === "warning" ? 0 : Number(amount),
      };
      const payload = JSON.stringify(isBonus ? bonus : single);
      if (request.current?.payload !== payload)
        request.current = { key: crypto.randomUUID(), payload };
      const key = request.current.key;
      const ids = isBonus
        ? unwrapAction(await recordPayrollBonuses({ ...bonus, request_key: key }))
        : [unwrapAction(await createPayrollEntry({ ...single, id: key, request_key: key }))];
      let photoError = false;
      await runWithConcurrency(ids.flatMap((id) => files.map((file) => ({ id, file }))), 3, async ({ id, file }) => {
        try {
          const f = new FormData();
          f.set("file", file);
          unwrapAction(await uploadPayrollPhoto(id, f));
        } catch {
          photoError = true;
        }
      });
      onOpenChange(false);
      if (photoError)
        toast.error(
          "Данные сохранены. Часть фото не загрузилась. Их можно прикрепить в карточках.",
        );
      else toast.success(isBonus
        ? issuing ? "Премии начислены и выплачены" : "Премии начислены"
        : "Запись добавлена");
      try {
        await onCreated(ids);
      } catch {
        toast.error("Данные сохранены. Обновите страницу, чтобы увидеть изменения.");
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось сохранить");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };
  return (
    <PayrollDetailDialog
      open={open}
      onOpenChange={(v) => {
        if (!busy) onOpenChange(v);
      }}
      title={kind === "allowance" ? "Надбавка за месяц" : kind === "bonus" ? "Добавить премию" : kind === "warning" ? "Добавить предупреждение" : "Добавить штраф"}
      description="Учитывается в расчёте зарплаты"
      footer={
        <div className={`${formStyle.footer} ${formStyle.totalRow}`}>
          {isBonus && <div aria-live="polite">
            <span>Итого</span>
            <strong>{medium === "money" ? <Money value={total} fraction={!Number.isInteger(total)} /> : <>{formatQuantityAmount(total, 2)} <small>б.</small></>}</strong>
          </div>}
          <div className="ml-auto flex items-center gap-2">
            <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>Отмена</Button>
            <Button disabled={busy || !valid} onClick={() => void submit()}>
              {busy ? "Сохраняем…" : issuing ? "Начислить и выдать" : isBonus ? "Начислить" : "Добавить"}
            </Button>
          </div>
        </div>
      }
    >
      <form
        className={formStyle.form}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {initialKind !== "allowance" && <div className={style.segment}>
          {[
            ["deduction", "Штраф"],
            ["bonus", "Премия"],
            ["warning", "Предупреждение"],
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={kind === id}
              disabled={busy}
              onClick={() => {
                if (id === kind) return;
                setKind(id === "bonus" || id === "warning" ? id : "deduction");
                setPayNow(false);
                if (id === "bonus" && employee && !selected.length) changeRecipients([employee]);
              }}
            >
              {label}
            </button>
          ))}
        </div>}
        {isBonus ? (
          <section className={formStyle.recipients} aria-label="Получатели премии">
            <div className={formStyle.recipientHeading}>
              <h3>Кому начисляем {selected.length > 0 && <span>{selected.length}</span>}</h3>
            </div>
            <PayrollEmployeePicker employees={employees} selectedIds={Object.keys(amounts)} multiple disabled={busy} onChange={changeRecipients} />
            {selected.length > 0 && <div className={formStyle.selectedPeople}>
              {selected.map((e) => (
                <div key={e.id} className={formStyle.person}>
                  <div className={formStyle.identity}>
                    <PayrollEmployeeCell name={e.name} role={e.role_name} avatarUrl={e.avatar_url} tone={e.department_color} />
                    {issuing && !e.role_id && <small className="text-destructive">Укажите должность сотрудника</small>}
                  </div>
                  <div className={formStyle.amountInput}>
                    <Input type="number" inputMode="decimal" min="0.01" step="0.01" max="1000000000"
                      aria-label={`Премия для ${e.name}`} placeholder="0" value={amounts[e.id]} disabled={busy}
                      onChange={(event) => setAmounts((prev) => ({ ...prev, [e.id]: event.target.value }))} />
                    <span>{medium === "money" ? "₽" : "б."}</span>
                  </div>
                  <button type="button" className={`${formStyle.removePerson} touch-target`} aria-label={`Убрать ${e.name}`}
                    disabled={busy} onClick={() => changeRecipients(Object.keys(amounts).filter((id) => id !== e.id))}>
                    <X size={15} />
                  </button>
                </div>
              ))}
            </div>}
          </section>
        ) : (
          <div className="space-y-2">
            <Label htmlFor="entry-employee">Сотрудник</Label>
            <PayrollEmployeePicker id="entry-employee" employees={employees} selectedIds={employee ? [employee] : []} disabled={busy} onChange={(ids) => setEmployee(ids[0] ?? "")} />
          </div>
        )}
        <div className={formStyle.fields}>
          <div>
            <Label htmlFor="entry-date">{kind === "allowance" ? "Месяц начисления" : isBonus ? "Дата начисления" : "Дата"}</Label>
            {kind === "allowance" ? <PayrollMonthPicker variant="field" ariaLabel="Месяц надбавки" prefix="" value={date} min={data.settings?.starts_on ?? month} disabled={busy} onChange={setDate}/> : <DatePicker id="entry-date" value={date} onChange={setDate} clearable={false} disabled={busy}/>}

          </div>
          {kind !== "warning" && kind !== "allowance" && (
            <div>
              <Label htmlFor="entry-medium">Начисление</Label>
              <Select value={medium} disabled={busy} onValueChange={(value) => {
                setMedium(value === "bonus" ? "bonus" : "money");
                setPayNow(false);
              }}>
                <SelectTrigger id="entry-medium">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="money">Деньги, ₽</SelectItem>
                  <SelectItem value="bonus">Бонусы</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
        {canPayNow && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Switch id="entry-pay-now" checked={payNow} disabled={busy} onCheckedChange={setPayNow} />
              <Label htmlFor="entry-pay-now">Сразу выдать премию</Label>
            </div>
            {issuing && (
              <div className={formStyle.fields}>
                <div>
                  <Label htmlFor="entry-bank">Счёт списания</Label>
                  <Combobox
                    id="entry-bank"
                    value={bank || null}
                    onChange={(v) => v && setBank(v)}
                    options={data.banks.map((account) => ({ value: account.id, label: account.name }))}
                    placeholder="Выберите счёт"
                    searchPlaceholder="Найти счёт"
                    emptyText="Счёт не найден"
                    disabled={busy}
                    triggerClassName={formStyle.select}
                  />
                  {!data.banks.length && <p className="text-xs text-muted-foreground">Нет доступных счетов</p>}
                </div>
                <div>
                  <Label htmlFor="entry-payout-date">Дата выплаты</Label>
                  <DatePicker id="entry-payout-date" value={payoutDate} onChange={setPayoutDate} clearable={false} disabled={busy} />
                </div>
              </div>
            )}
          </div>
        )}
        {kind !== "warning" && !isBonus && (
          <div className="space-y-2">
            <Label htmlFor="entry-amount">
              Сумма{medium === "money" ? ", ₽" : " бонусов"}
            </Label>
            <Input
              id="entry-amount"
              type="number"
              min="0.01"
              step="0.01"
              value={amount}
              disabled={busy}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0"
            />
          </div>
        )}
        <div className="space-y-2">
          <Label htmlFor="entry-reason">Основание</Label>
          <Textarea
            id="entry-reason"
            placeholder={kind === "allowance" ? "Например, KPI старшего мастера за месяц" : "Что произошло"}
            value={reason}
            disabled={busy}
            onChange={(e) => setReason(e.target.value)}
            maxLength={4000}
          />
        </div>
        <label className={style.upload}>
          <Camera size={17} />
          {files.length
            ? `Фотографий: ${files.length}`
            : "Прикрепить фотографии"}
          <input
            type="file"
            disabled={busy}
            multiple
            accept="image/jpeg,image/png,image/webp"
            onChange={(e) =>
              setFiles(Array.from(e.target.files ?? []).slice(0, 6))
            }
          />
        </label>
        {isBonus && selected.length > 1 && files.length > 0 && (
          <p className="text-xs text-muted-foreground">Фотографии будут приложены к каждой премии.</p>
        )}
        {kind !== "warning" && medium === "bonus" && (
          <p className={style.parallel}>
            Состояние бонусной операции появится в карточке записи.
          </p>
        )}
      </form>
    </PayrollDetailDialog>
  );
}
