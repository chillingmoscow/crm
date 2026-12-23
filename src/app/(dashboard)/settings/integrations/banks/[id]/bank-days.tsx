"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowDownLeft, ArrowLeft, ArrowUpRight, Loader2, Wallet } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DrawerSection, DrawerStatus, DrawerSummary, DrawerSummaryItem } from "@/components/ui/drawer-blocks";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { CardSection, CardTable } from "@/components/shared/card-table";
import { Money } from "@/components/shared/money";
import { MonthPicker } from "@/components/shared/month-picker";
import { PeriodStepper } from "@/components/shared/period-stepper";
import { useExitValue } from "@/hooks/use-exit-value";
import { actionErrorMessage, unwrapAction } from "@/lib/actions/result";
import { deploySafe } from "@/lib/deploy/client";
import { formatDayMonth, formatWeekdayDayMonth } from "@/lib/format/date";
import { countRu } from "@/lib/format/plural";
import { BANK_NAMES, bankDayStatus, DAY_PROBLEM_TEXT } from "@/lib/integrations/banks/health";
import type { BankConnectionItem } from "@/lib/integrations/banks/data";
import type { BankAccountOption, BankDayRow, BankOperationRow } from "@/lib/integrations/banks/types";
import { cn } from "@/lib/utils";
import { IntegrationLayout, IntegrationStatus, IntegrationWarning } from "../../_components/integration-layout";
import { readBankDayOperations, readBankDays, rereadBankDay as rereadRaw } from "../actions";

const rereadBankDay = deploySafe(rereadRaw);

const shift = (month: string, by: number) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + by, 1)).toISOString().slice(0, 7);
const time = (at: string) => new Date(at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Moscow" });
const capital = (text: string | null) => (text ? text[0].toUpperCase() + text.slice(1) : "");

/** Ответ на устаревший запрос (месяц или день уже сменили) не показываем. */
function useLoad<T>(key: string | null, load: () => Promise<T>, fallback: string) {
  const [state, setState] = useState<{ key: string | null; data: T | null; error: string }>({ key: null, data: null, error: "" });
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(load);
  useEffect(() => { latest.current = load; });
  useEffect(() => {
    if (!key) return;
    let live = true;
    setState({ key, data: null, error: "" });
    latest.current().then(data => { if (live) setState({ key, data, error: "" }); }, e => { if (live) setState({ key, data: null, error: actionErrorMessage(e, fallback) }); });
    return () => { live = false; };
  }, [key, attempt, fallback]);
  const current = state.key === key;
  return { data: current ? state.data : null, error: current ? state.error : "", retry: () => setAttempt(n => n + 1) };
}

export function BankDays({ connection, account, today }: { connection: BankConnectionItem; account: BankAccountOption | null; today: string }) {
  const first = connection.sync_from.slice(0, 7), last = today.slice(0, 7);
  const [month, setMonth] = useState(last);
  const [day, setDay] = useState<BankDayRow | null>(null);
  const shown = useExitValue(day);
  const days = useLoad(month, async () => unwrapAction(await readBankDays(connection.id, month)), "Не удалось загрузить сверку");
  const operations = useLoad(shown?.day ?? null, async () => unwrapAction(await readBankDayOperations(connection.id, shown!.day)), "Не удалось загрузить операции дня");
  const [rereading, setRereading] = useState(false);

  const reread = async (d: BankDayRow) => {
    setRereading(true);
    try {
      const r = unwrapAction(await rereadBankDay(connection.id, d.day));
      if (r.error) return void toast.error(r.error);
      const fresh = unwrapAction(await readBankDays(connection.id, d.day.slice(0, 7))).find(x => x.day === d.day);
      setDay(now => now?.day === d.day ? fresh ?? null : now);
      days.retry(); operations.retry();
      if (fresh?.problem) toast.warning("День перечитан, расхождение осталось"); else toast.success("День перечитан, цифры сошлись");
    } catch (e) {
      toast.error(actionErrorMessage(e, "Не удалось перечитать день"));
    } finally {
      setRereading(false);
    }
  };

  return <IntegrationLayout provider="banks" title={`${BANK_NAMES[connection.provider]}: сверка по дням`}
    status={<IntegrationStatus tone={connection.health.tone}>{connection.health.label}</IntegrationStatus>}
    context={account ? `${account.name}, счёт\u00a0•${account.last4}` : undefined}
    actions={<Button asChild variant="outline"><Link href="/settings/integrations/banks"><ArrowLeft className="size-4" />К подключениям</Link></Button>}>
    <CardSection title="Дни выписки" flush meta={<PeriodStepper previous="Предыдущий месяц" next="Следующий месяц" previousDisabled={month <= first} nextDisabled={month >= last} onPrevious={() => setMonth(m => shift(m, -1))} onNext={() => setMonth(m => shift(m, 1))}>
      <MonthPicker variant="period" prefix="" ariaLabel="Месяц сверки" value={`${month}-01`} min={`${first}-01`} max={`${last}-01`} onChange={v => setMonth(v.slice(0, 7))} />
    </PeriodStepper>}>
      {days.error ? <EmptyState illustration="error" title="Не удалось загрузить сверку" description={days.error} action={<Button variant="outline" onClick={days.retry}>Повторить</Button>} />
        : !days.data ? <div className="space-y-2 px-5 pb-5" aria-busy="true">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-11 w-full" />)}</div>
        : days.data.length === 0 ? <EmptyState illustration="empty" title="Выписки за этот месяц нет" description="История загружается по дням, загляните позже" />
        : <CardTable label="Сверка по дням" rows={days.data} rowKey={d => d.day} columns={[
          { key: "day", label: "День", title: true, cell: d => <button type="button" className="rounded-sm text-left font-medium hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setDay(d)}>{formatDayMonth(d.day)}</button> },
          { key: "income", label: "Приход", numeric: true, cell: d => <Money value={Number(d.income)} fraction="auto" /> },
          { key: "expense", label: "Расход", numeric: true, cell: d => <Money value={Number(d.expense)} fraction="auto" /> },
          { key: "closing", label: "Остаток на конец", numeric: true, cell: d => <Money value={d.bank_closing === null ? null : Number(d.bank_closing)} fraction="auto" /> },
          { key: "status", label: "Сверка", cell: d => { const s = bankDayStatus(d); return <IntegrationStatus tone={s.tone}>{s.label}</IntegrationStatus>; } },
        ]} />}
    </CardSection>

    <EditDrawer open={!!day} onOpenChange={next => { if (!next) setDay(null); }} title={capital(formatWeekdayDayMonth(shown?.day))}
      description={shown ? countRu(shown.income_count + shown.expense_count, "операция", "операции", "операций") : undefined}
      titleAccessory={shown ? <DrawerStatus {...bankDayStatus(shown)} /> : undefined}>
      {shown ? <div className="space-y-9">
        <div className="space-y-4">
          {shown.problem ? <IntegrationWarning action={connection.status === "active" || connection.status === "error"
            ? <Button variant="outline" size="sm" disabled={rereading} aria-busy={rereading || undefined} onClick={() => void reread(shown)}>{rereading ? <Loader2 className="size-4 animate-spin" /> : null}{rereading ? "Перечитываем…" : "Перечитать день"}</Button> : null}>{DAY_PROBLEM_TEXT[shown.problem]}</IntegrationWarning> : null}
          <DrawerSummary label="Цифры дня">
            <Figure icon={<ArrowDownLeft className="size-4" />} label="Приход" ours={shown.income} bank={shown.bank_income} />
            <Figure icon={<ArrowUpRight className="size-4" />} label="Расход" ours={shown.expense} bank={shown.bank_expense} />
            {shown.bank_opening !== null && shown.bank_closing !== null ? <DrawerSummaryItem icon={<Wallet className="size-4" />} label="Остаток на начало и на конец"><Money value={Number(shown.bank_opening)} fraction="auto" /> → <Money value={Number(shown.bank_closing)} fraction="auto" /></DrawerSummaryItem> : null}
          </DrawerSummary>
        </div>
        <DrawerSection title="Операции">
          {operations.error ? <EmptyState illustration="error" title="Не удалось загрузить операции" description={operations.error} action={<Button variant="outline" onClick={operations.retry}>Повторить</Button>} />
            : !operations.data ? <div className="space-y-2" aria-busy="true">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-14 w-full" />)}</div>
            : operations.data.length === 0 ? <p className="text-sm text-muted-foreground">Операций за день нет</p>
            : <ul className="divide-y">{operations.data.map(o => <OperationRow key={o.id} o={o} />)}</ul>}
        </DrawerSection>
      </div> : null}
    </EditDrawer>
  </IntegrationLayout>;
}

/** Наша сумма; цифра банка — только если отличается: одинаковые дважды не пишем. */
function Figure({ icon, label, ours, bank }: { icon: React.ReactNode; label: string; ours: number; bank: number | null }) {
  const differs = bank !== null && Number(bank) !== Number(ours);
  return <DrawerSummaryItem icon={icon} label={label}><Money value={Number(ours)} fraction="auto" />
    {differs ? <span className="block text-[13px] text-amber-700 dark:text-amber-400">В банке <Money value={Number(bank)} fraction="auto" /></span> : null}</DrawerSummaryItem>;
}

function OperationRow({ o }: { o: BankOperationRow }) {
  return <li className={cn("flex items-start justify-between gap-4 py-3 text-sm first:pt-0", o.removed_at && "text-muted-foreground")}>
    <div className="min-w-0 space-y-0.5">
      <p className="break-words font-medium">{o.counterparty_name || "Без контрагента"}</p>
      {o.description ? <p className="break-words text-[13px] text-muted-foreground">{o.description}</p> : null}
      <p className="text-xs text-muted-foreground">{time(o.occurred_at)}{o.document_number ? `, документ № ${o.document_number}` : ""}</p>
      {o.removed_at ? <p className="text-xs">Банк убрал операцию из выписки, в суммах её нет</p> : null}
    </div>
    <span className={cn("shrink-0", o.removed_at && "line-through")}><Money value={o.direction === "income" ? Number(o.amount) : -Number(o.amount)} signed fraction="auto" /></span>
  </li>;
}
