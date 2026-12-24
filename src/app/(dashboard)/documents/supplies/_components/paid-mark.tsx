"use client";

import { useEffect, useRef, useState } from "react";
import { addDays } from "date-fns";
import { BadgeCheck, CircleDashed, Undo2 } from "lucide-react";
import { toast } from "sonner";

import { ConfirmDialog, ConsequenceList, type DialogConsequence } from "@/components/shared/confirm-dialog";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { DrawerSection } from "@/components/ui/drawer-blocks";
import { Field } from "@/components/ui/field";
import { OptionSelect } from "@/components/ui/option-select";
import { Skeleton } from "@/components/ui/skeleton";
import { actionErrorMessage, unwrapAction } from "@/lib/actions/result";
import { deploySafe } from "@/lib/deploy/client";
import { formatDayMonth } from "@/lib/format/date";
import { MAX_BACKDATE_DAYS } from "@/lib/stock/acts/form";
import { formatCents } from "@/lib/stock/acts/supply-money";
import { missesAdesk } from "@/lib/stock/acts/supply-payment";
import { supplyNumber } from "@/lib/supplies/number";
import type { SupplyRow } from "@/lib/supplies/types";
import {
  loadSupplyPayment,
  markSupplyPaid as markSupplyPaidRaw,
  unmarkSupplyPaid as unmarkSupplyPaidRaw,
  type SupplyPaymentInfo,
} from "../payment-actions";

const markSupplyPaid = deploySafe(markSupplyPaidRaw);
const unmarkSupplyPaid = deploySafe(unmarkSupplyPaidRaw);
/** Как часто открытая карточка спрашивает, дошла ли отметка. */
const CHECK_MS = 15_000;

const paidText = (date: string | null, account: string | null) =>
  [formatDayMonth(date), account].filter(Boolean).join(", ") || "дата и счёт не указаны";

/**
 * Отметка «оплачено» в Quick Resto. Это не расход в финансах: расход связывают отдельно, в секции ниже.
 * Строится из строки списка, поэтому работает и без подключённого чтения накладных.
 */
export function PaidMark({
  row,
  venueId,
  canMark,
  busyRef,
  onChanged,
}: {
  row: SupplyRow;
  venueId: string;
  canMark: boolean;
  /** Пока отметка записывается, панель не закрывается. */
  busyRef: { current: boolean };
  onChanged: () => Promise<unknown>;
}) {
  const { data } = row;
  const checking = row.payment.checking;
  const [dialog, setDialog] = useState<"mark" | "unmark" | null>(null);
  const [info, setInfo] = useState<SupplyPaymentInfo | null>(null);
  const [accountId, setAccountId] = useState("");
  const [date, setDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Ответ закрытого окна не попадает в открытое заново.
  const request = useRef(0);

  // Исход прошлой отметки неизвестен: спрашиваем, пока карточка открыта. Без карточки это сделает общий тик.
  const changedRef = useRef(onChanged);
  useEffect(() => {
    changedRef.current = onChanged;
  }, [onChanged]);
  useEffect(() => {
    if (!checking || !canMark) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      const r = await loadSupplyPayment(venueId, row.id).catch(() => null);
      if (!active) return;
      // Отметку мог разобрать и общий тик: тогда здесь ничего не изменилось, а строка списка отстала.
      if (r?.ok && r.data.state !== "checking") await changedRef.current();
      if (active) timer = setTimeout(() => void check(), CHECK_MS);
    };
    void check();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [checking, canMark, venueId, row.id]);

  const open = async (kind: "mark" | "unmark") => {
    const own = ++request.current;
    setDialog(kind);
    setInfo(null);
    setError("");
    try {
      const next = unwrapAction(await loadSupplyPayment(venueId, row.id));
      if (own === request.current) {
        setInfo(next);
        setAccountId(next.defaultAccountId === null ? "" : String(next.defaultAccountId));
        setDate(next.today);
      }
      if (next.changed || next.state !== (checking ? "checking" : data.paid ? "paid" : "unpaid")) await onChanged();
    } catch (e) {
      if (own === request.current) setError(actionErrorMessage(e, "Quick Resto не ответил. Попробуйте ещё раз"));
    }
  };
  const close = () => {
    request.current++;
    setDialog(null);
  };

  const submit = async () => {
    const paid = dialog === "mark";
    setBusy(true);
    busyRef.current = true;
    setError("");
    try {
      const r = unwrapAction(
        paid
          ? await markSupplyPaid({ venueId, rowId: row.id, accountId: Number(accountId), date })
          : await unmarkSupplyPaid({ venueId, rowId: row.id }),
      );
      close();
      if (r.state === "checking")
        toast.message("Quick Resto не подтвердил отметку. Проверяем, записалась ли она", { description: r.reason });
      else toast.success(paid ? "Накладная отмечена оплаченной" : "Отметка об оплате снята");
    } catch (e) {
      setError(actionErrorMessage(e, paid ? "Не удалось отметить оплату" : "Не удалось снять отметку"));
    } finally {
      setBusy(false);
      busyRef.current = false;
    }
    // И после ошибки: отметку могли поставить прямо в Quick Resto, тогда список уже отстал.
    await onChanged();
  };

  const name = supplyNumber(data.number);
  const loading = !info && !error;
  const now = info ? new Date(`${info.today}T12:00:00`) : new Date();
  // Пока окно открывалось, накладную отметили или сняли отметку в Quick Resto.
  const restriction = !info
    ? undefined
    : info.state === "checking"
      ? "Прошлая отметка ещё проверяется. Подождите минуту"
      : dialog === "mark" && info.state === "paid"
        ? `Накладную уже отметили оплаченной: ${paidText(info.paidDate, info.accountTitle)}`
        : dialog === "unmark" && info.state === "unpaid"
          ? "Отметку уже сняли"
          : dialog === "mark" && info.accounts.length === 0
            ? "В Quick Resto нет счетов оплаты. Заведите счёт там и откройте окно ещё раз"
            : undefined;

  const effects: DialogConsequence[] = [];
  if (info?.lastPaidDate)
    effects.push({
      text: `Оплату уже отмечали ${formatDayMonth(info.lastPaidDate)}, потом сняли. Проверьте, нет ли расхода в Adesk, чтобы он не задвоился`,
      kind: "irreversible",
    });
  if (info && date && missesAdesk(date, info.today))
    effects.push({ text: "Оплата давняя: расход в Adesk по отметке не появится. Если его там нет и из банка он не придёт, внесите вручную", kind: "irreversible" });

  return (
    <DrawerSection
      title="Оплата"
      actions={
        canMark && !checking && !row.missing && data.processed ? (
          <Button size="sm" variant="outline" className="gap-2" onClick={() => void open(data.paid ? "unmark" : "mark")}>
            {data.paid ? <Undo2 className="size-4" /> : <BadgeCheck className="size-4" />}
            {data.paid ? "Снять отметку" : "Отметить оплаченной"}
          </Button>
        ) : undefined
      }
    >
      <p className="flex min-w-0 items-start gap-2 text-sm" role="status">
        {data.paid && !checking ? (
          <BadgeCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
        ) : (
          <CircleDashed aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 break-words">
          {checking
            ? "Проверяем, записалась ли отметка в Quick Resto"
            : data.paid
              ? `Оплачена: ${paidText(data.paidDate, data.accountTitle)}`
              : "Не оплачена"}
        </span>
      </p>

      <ConfirmDialog
        open={dialog === "mark"}
        onOpenChange={(next) => !next && close()}
        icon={BadgeCheck}
        title={`Отметить накладную ${name} оплаченной?`}
        description={[data.providerName, formatCents(data.amountCents)].filter(Boolean).join(", ")}
        confirmLabel="Отметить оплаченной"
        pendingLabel="Отмечаем…"
        busy={busy}
        confirmDisabled={!info || !accountId || !date}
        restriction={restriction}
        error={error}
        onConfirm={() => void submit()}
      >
        {loading ? (
          <div role="status" aria-label="Загружаем счета" className="space-y-4">
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
          </div>
        ) : info && !restriction ? (
          <div className="space-y-4">
            <Field label="Счёт оплаты" required hint="Счета из Quick Resto">
              {(control) => (
                <OptionSelect
                  {...control}
                  value={accountId}
                  onValueChange={setAccountId}
                  placeholder="Выберите счёт"
                  disabled={busy}
                  options={info.accounts.map((a) => ({ value: String(a.id), label: a.title }))}
                />
              )}
            </Field>
            <Field label="Дата оплаты" required>
              {(control) => (
                <DatePicker
                  {...control}
                  value={date}
                  onChange={(next) => next && setDate(next)}
                  clearable={false}
                  disabled={busy}
                  fromDate={addDays(now, -MAX_BACKDATE_DAYS)}
                  toDate={now}
                  startYear={now.getFullYear() - 1}
                  endYear={now.getFullYear()}
                />
              )}
            </Field>
            {effects.length > 0 && <ConsequenceList items={effects} />}
          </div>
        ) : null}
      </ConfirmDialog>

      <ConfirmDialog
        open={dialog === "unmark"}
        onOpenChange={(next) => !next && close()}
        tone="warning"
        icon={Undo2}
        title={`Снять отметку об оплате с накладной ${name}?`}
        description={[data.providerName, formatCents(data.amountCents)].filter(Boolean).join(", ")}
        consequences={[
          { text: "В Quick Resto накладная снова станет неоплаченной, дата и счёт сотрутся", kind: "remove" },
          { text: "Баланс счёта в Quick Resto не восстановится: списанная сумма туда не вернётся", kind: "keep" },
          { text: "Расход в Adesk, если он уже появился, останется: уберите его там сами", kind: "keep" },
          { text: "Если потом изменить сумму, в Adesk она не попадёт", kind: "info" },
        ]}
        confirmLabel="Снять отметку"
        pendingLabel="Снимаем…"
        busy={busy}
        confirmDisabled={!info}
        restriction={restriction}
        error={error}
        onConfirm={() => void submit()}
      />
    </DrawerSection>
  );
}
