"use client";
import { useState } from "react";
import Link from "next/link";
import { RefreshCcw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { CardSection, CardTable } from "@/components/shared/card-table";
import { LocalDateTime } from "@/components/shared/local-date-time";
import { Money } from "@/components/shared/money";
import { PeriodStepper } from "@/components/shared/period-stepper";
import { SegmentSwitch } from "@/components/shared/segment-switch";
import { actionErrorMessage, unwrapAction } from "@/lib/actions/result";
import { deploySafe } from "@/lib/deploy/client";
import { formatAmount } from "@/lib/format/amount";
import { accountStatus } from "@/lib/integrations/adesk/health";
import type { AdeskPageData } from "@/lib/integrations/adesk/data";
import { IntegrationFacts, IntegrationLayout, IntegrationNotice, IntegrationSection, IntegrationStatus, IntegrationWarning } from "../_components/integration-layout";
import { readAdesk, refreshAdesk as refreshRaw } from "./actions";

const refreshAdesk = deploySafe(refreshRaw);

const monthName = (month: string) => {
  const name = new Date(`${month}T00:00:00Z`).toLocaleDateString("ru-RU", { month: "long", timeZone: "UTC" });
  return name[0].toUpperCase() + name.slice(1);
};
const number = (n: number | null) => (n === null ? "—" : n.toLocaleString("ru-RU"));

/** Adesk называет рубль «RUR». Валютные счета показываем в их валюте, а не со знаком ₽. */
function Balance({ value, currency }: { value: number | null; currency: string }) {
  if (value === null || currency === "RUR" || currency === "RUB") return <Money value={value === null ? null : Number(value)} fraction="auto" />;
  return <span className="whitespace-nowrap tabular-nums">{Number(value) < 0 ? "−" : ""}{formatAmount(Math.abs(Number(value)), 2)}{"\u00a0"}{currency}</span>;
}

export function AdeskScreen({ initial }: { initial: AdeskPageData }) {
  const [data, setData] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [closed, setClosed] = useState<"open" | "closed">("open");
  const { mirror, accounts, months, unlinked } = data;
  const years = [...new Set(months.map(m => m.month.slice(0, 4)))].sort();
  const [picked, setPicked] = useState<string | null>(null);
  const year = picked && years.includes(picked) ? picked : years.at(-1);
  const at = year ? years.indexOf(year) : -1;

  const shown = accounts.filter(a => a.closed === (closed === "closed"));
  const different = accounts.filter(a => accountStatus(a).tone === "warning");
  const ofYear = months.filter(m => m.month.startsWith(year ?? "—"));
  const sum = (key: "income" | "expense" | "transfers" | "operations") => ofYear.reduce((s, m) => s + Math.round(Number(m[key]) * 100), 0) / 100;

  const refresh = async () => {
    setBusy(true);
    try {
      const r = unwrapAction(await refreshAdesk());
      const fresh = unwrapAction(await readAdesk());
      if (fresh) setData(fresh);
      if (r.error) toast.error(r.error);
      else if (r.outcome === "matched") toast.success("Обновлено, остатки сходятся");
      else if (r.outcome === "different") toast.warning("Обновлено, но остатки пока не сходятся");
      else if (r.outcome === "moving") toast.info("Операции в Adesk менялись, сверим через пару минут");
      else if (r.outcome === "busy") toast.info("Данные уже обновляются");
      else toast.info("История ещё загружается, это займёт несколько минут");
    } catch (e) {
      toast.error(actionErrorMessage(e, "Не удалось обновить данные Adesk"));
    } finally {
      setBusy(false);
    }
  };

  return <IntegrationLayout provider="adesk" title="Adesk"
    status={<IntegrationStatus tone={mirror.health.tone}>{mirror.health.label}</IntegrationStatus>}
    context={mirror.last_synced_at ? <>Обновлено <LocalDateTime value={mirror.last_synced_at} variant="dayTime" /></> : undefined}
    actions={mirror.enabled ? <Button variant="outline" disabled={busy} aria-busy={busy || undefined} onClick={() => void refresh()}>
      <RefreshCcw className={busy ? "size-4 animate-spin motion-reduce:animate-none" : "size-4"} />{busy ? "Обновляем…" : "Обновить сейчас"}
    </Button> : null}>
    {mirror.health.alert ? <IntegrationWarning>{mirror.health.alert}{mirror.problem_since && mirror.health.label === "Не сходится" && different.length ? `: ${different.map(a => a.name).join(", ")}` : ""}</IntegrationWarning>
      : mirror.last_error ? <IntegrationWarning>{mirror.last_error}</IntegrationWarning> : null}

    <IntegrationSection title="Копия данных" description="Операции и остатки в «Финансах» от неё пока не меняются">
      <IntegrationFacts items={[
        { label: "Операций в Adesk", value: number(mirror.adesk_total) },
        { label: "Загружено", value: number(mirror.our_total) },
        { label: "Всё сходилось", value: mirror.matched_at ? <LocalDateTime value={mirror.matched_at} variant="dayTime" /> : "Ещё не сверяли" },
        { label: "История прочитана", value: mirror.full_read_at ? <LocalDateTime value={mirror.full_read_at} variant="dayTime" /> : "Загружается, это займёт несколько минут" },
      ]} />
    </IntegrationSection>

    <IntegrationSection title="Соответствие справочников" description="Какие наши счета, статьи и контрагенты стоят за записями Adesk. Нужно, чтобы перенести операции в «Финансы»"
      actions={<Button asChild variant="outline"><Link href="/settings/integrations/adesk/mapping">{unlinked === 0 ? "Открыть" : "Разобрать"}</Link></Button>}>
      <IntegrationFacts items={[{ label: "Ждут решения", value: unlinked === 0 ? "Всё разобрано" : number(unlinked) }]} />
    </IntegrationSection>

    <CardSection title="Счета" flush meta={<SegmentSwitch ariaLabel="Какие счета показать" value={closed} onChange={setClosed} options={[{ value: "open", label: "Открытые" }, { value: "closed", label: "Закрытые" }]} />}>
      {shown.length === 0 ? <EmptyState illustration="empty" title={accounts.length ? "Таких счетов нет" : "Счета ещё не загружены"} description={accounts.length ? undefined : "Они появятся, когда загрузится история"} />
        : <CardTable label="Сверка остатков" rows={shown} rowKey={a => String(a.adesk_id)} columns={[
          { key: "name", label: "Счёт", title: true, cell: a => <span className="break-words font-medium">{a.name}</span> },
          { key: "adesk", label: "Остаток в Adesk", numeric: true, cell: a => <Balance value={a.amount} currency={a.currency} /> },
          { key: "ours", label: "По операциям", numeric: true, cell: a => <Balance value={a.our_amount} currency={a.currency} /> },
          { key: "status", label: "Сверка", cell: a => { const s = accountStatus(a); return <IntegrationStatus tone={s.tone}>{s.label}</IntegrationStatus>; } },
        ]} />}
    </CardSection>

    <CardSection title="Обороты по месяцам" flush meta={year ? <PeriodStepper previous="Предыдущий год" next="Следующий год" previousDisabled={at <= 0} nextDisabled={at >= years.length - 1} onPrevious={() => setPicked(years[at - 1])} onNext={() => setPicked(years[at + 1])}>
      <span className="inline-flex h-full items-center border-x border-brand/15 px-3 text-[13px] font-medium tabular-nums text-brand" aria-live="polite">{year}</span>
    </PeriodStepper> : null}>
      {ofYear.length === 0 ? <EmptyState illustration="empty" title="Операций пока нет" description="Они появятся, когда загрузится история" />
        : <>
          <CardTable label={`Обороты за ${year} год`} rows={ofYear} rowKey={m => m.month} columns={[
            { key: "month", label: "Месяц", title: true, cell: m => <span className="font-medium">{monthName(m.month)}</span> },
            { key: "income", label: "Приход", numeric: true, cell: m => <Money value={Number(m.income)} fraction="auto" /> },
            { key: "expense", label: "Расход", numeric: true, cell: m => <Money value={Number(m.expense)} fraction="auto" /> },
            { key: "transfers", label: "Переводы", numeric: true, cell: m => <Money value={Number(m.transfers)} fraction="auto" /> },
            { key: "operations", label: "Операций", numeric: true, cell: m => number(m.operations) },
          ]} footer={{ month: "За год", income: <Money value={sum("income")} fraction="auto" />, expense: <Money value={sum("expense")} fraction="auto" />, transfers: <Money value={sum("transfers")} fraction="auto" />, operations: number(sum("operations")) }} />
          <div className="border-t px-5 py-3"><IntegrationNotice>Переводы между своими счетами в приход и расход не входят. Плановые операции не считаются.</IntegrationNotice></div>
        </>}
    </CardSection>
  </IntegrationLayout>;
}
