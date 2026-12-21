import { ArrowRightLeft, Banknote, CalendarCheck, CheckCheck, CircleSlash, ClipboardList, HandCoins, Pencil, ScanSearch, Settings2, Target, Undo2, Wine } from "lucide-react";

import type { AuditEvent } from "@/lib/audit/list";
import type { AuditEventSpec } from "./format";
import { formatAuditDate as formatDate } from "./labels";
import { auditMoney, handOutPhrase } from "./payroll-payout-text";

// План выплат зарплаты (миграция 391): формирование и пересчёт черновика,
// правка строки, утверждение и отмена, выдача дня и «Выплачено» переводом,
// настройки графика выплат. Пишут действия из people/payroll/payout-actions.ts.
// Этап 3 (миграция 409): утренняя сверка с изъятием из кассы, автоперенос
// остатка месяца, закрытие карточки «На разбор».
// Миграция 418: дни выплат, поставленные планом, переносятся по графику
// (замены, новые смены, пропущенная выдача) — payout-engine.followPlanDays.
// KPI старших (миграция 415): условия KPI должности, итоги месяца, план
// продаж алкоголя — пишет база в payroll_kpi_terms_save, payroll_kpi_save и
// sales_alcohol_plan_save.
// Рабочая станция (миграция 463): отметка «Выдал(а)» — только «отдал(а) на
// руки», деньги и строку плана не меняет; фразы — payroll-payout-text.ts.

const INFO = "text-brand bg-brand/10";
const CREATED = "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400";
const NEUTRAL = "text-muted-foreground bg-muted";

/** В деталях неизвестная сумма — «—». */
const money = (value: unknown): string => auditMoney(value) ?? "—";

const MONTHS = [
  "январь", "февраль", "март", "апрель", "май", "июнь",
  "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь",
];
function monthName(value: unknown): string {
  const m = /^(\d{4})-(\d{2})/.exec(typeof value === "string" ? value : "");
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : "";
}
const SCHEDULES: Record<string, string> = { main: "основной", cleaner: "клинер", transfer: "переводом" };

function Plan({ e }: { e: AuditEvent }) {
  const schedule = SCHEDULES[String(e.details.schedule ?? "")];
  return (
    <p className="text-xs text-muted-foreground">
      За {monthName(e.details.month)}
      {schedule && <> · график «{schedule}»</>}
      {e.details.total != null && <> · {money(e.details.total)}</>}
      {e.details.rows != null && <> · строк {Number(e.details.rows)}</>}
    </p>
  );
}

function Issue({ e }: { e: AuditEvent }) {
  const lines = Array.isArray(e.details.lines) ? (e.details.lines as { name?: string; amount?: number }[]) : [];
  const moves = Array.isArray(e.details.moves) ? (e.details.moves as { name?: string; to?: string }[]) : [];
  const notMoved = Array.isArray(e.details.not_moved) ? (e.details.not_moved as string[]) : [];
  const transfer = e.details.method === "transfer";
  return (
    <div className="space-y-0.5 text-xs text-muted-foreground">
      <p>
        За {monthName(e.details.month)} · {transfer ? "переводом" : "наличными"} · {money(e.details.total)}
        {e.details.business_date ? <> · {formatDate(e.details.business_date)}</> : null}
      </p>
      {lines.length > 0 && <p>{lines.map((l) => `${l.name ?? "Сотрудник"} ${money(l.amount)}`).join(", ")}</p>}
      {moves.length > 0 && (
        <p>Перенесено на следующую смену: {moves.map((m) => `${m.name ?? "Сотрудник"} → ${m.to ? formatDate(m.to) : "?"}`).join(", ")}</p>
      )}
      {notMoved.length > 0 && <p>Выбрать день вручную: {notMoved.join(", ")}</p>}
      {!transfer && e.details.message_sent != null && (
        <p>{e.details.message_sent ? "Сообщение менеджерам отправлено" : "Сообщение менеджерам не отправлено"}</p>
      )}
    </div>
  );
}

export const payrollPayoutAuditSpecs: Record<string, AuditEventSpec> = {
  "payroll.payout_plan.created": {
    icon: ClipboardList,
    iconClass: CREATED,
    buildHeadline: () => <>сформировал(а) план выплат</>,
    buildDetails: (e) => <Plan e={e} />,
  },
  "payroll.payout_plan.recalculated": {
    icon: ClipboardList,
    iconClass: INFO,
    buildHeadline: () => <>пересчитал(а) план выплат</>,
    buildDetails: (e) => <Plan e={e} />,
  },
  "payroll.payout_plan.approved": {
    icon: CalendarCheck,
    iconClass: CREATED,
    buildHeadline: () => <>утвердил(а) план выплат</>,
    buildDetails: (e) => <Plan e={e} />,
  },
  "payroll.payout_plan.cancelled": {
    icon: CircleSlash,
    iconClass: NEUTRAL,
    buildHeadline: () => <>отменил(а) план выплат</>,
    buildDetails: (e) => <Plan e={e} />,
  },
  "payroll.payout_plan.row_changed": {
    icon: Pencil,
    iconClass: INFO,
    buildHeadline: (e) => <>изменил(а) сумму в плане выплат · {String(e.details.employee_name ?? "Сотрудник")}</>,
    buildDetails: (e) => (
      <p className="text-xs text-muted-foreground">
        {money(e.details.previous_amount)} → {money(e.details.amount)}
        {e.details.pay_date !== e.details.previous_pay_date && (
          <> · день {e.details.previous_pay_date ? formatDate(e.details.previous_pay_date) : "не выбран"} → {e.details.pay_date ? formatDate(e.details.pay_date) : "не выбран"}</>
        )}
        {typeof e.details.reason === "string" && <span className="block">{e.details.reason}</span>}
      </p>
    ),
  },
  "payroll.payout_plan.issued": {
    icon: Banknote,
    iconClass: CREATED,
    buildHeadline: (e) => (
      <>
        {e.details.method === "transfer"
          ? "отметил(а) выплату по счёту"
          : e.details.automatic
            ? "выдана зарплата по плану автоматически"
            : "выдал(а) зарплату по плану"}
      </>
    ),
    buildDetails: (e) => <Issue e={e} />,
  },
  "payroll.payout_plan.auto_failed": {
    icon: CircleSlash,
    iconClass: NEUTRAL,
    buildHeadline: () => <>автовыдача по плану не проведена</>,
    buildDetails: (e) => {
      const waiting = Array.isArray(e.details.waiting) ? (e.details.waiting as string[]) : [];
      return (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          <p>
            {e.details.business_date ? <>{formatDate(e.details.business_date)} · </> : null}
            {String(e.details.reason ?? "")}
          </p>
          {waiting.length > 0 && <p>Ждут выдачи: {waiting.join(", ")}</p>}
        </div>
      );
    },
  },
  "payroll.payout_plan.reconciled": {
    icon: ScanSearch,
    iconClass: INFO,
    buildHeadline: (e) => (
      <>{e.details.state === "matched" ? "выдача сверена с изъятием из кассы" : "выдача не сошлась с изъятием из кассы"}</>
    ),
    buildDetails: (e) => (
      <p className="text-xs text-muted-foreground">
        {e.details.business_date ? <>{formatDate(e.details.business_date)} · </> : null}
        проведено {money(e.details.issued)} · изъято {money(e.details.withdrawn)}
      </p>
    ),
  },
  "payroll.payout_plan.carried": {
    icon: ArrowRightLeft,
    iconClass: INFO,
    buildHeadline: (e) => (
      <>{e.details.late === true ? "перенесена поправка месяца, внесённая после выплат" : "перенесён остаток месяца после второй выплаты"}</>
    ),
    buildDetails: (e) => {
      const lines = Array.isArray(e.details.lines) ? (e.details.lines as { name?: string; amount?: number }[]) : [];
      return (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          <p>
            За {monthName(e.details.month)}
            {e.details.to_month ? <> → к выплате за {monthName(e.details.to_month)}</> : null} · {money(e.details.total)}
          </p>
          {lines.length > 0 && <p>{lines.map((l) => `${l.name ?? "Сотрудник"} ${money(l.amount)}`).join(", ")}</p>}
        </div>
      );
    },
  },
  "payroll.payout_plan.rows_added": {
    icon: CalendarCheck,
    iconClass: INFO,
    buildHeadline: () => <>в план выплат добавлены сотрудники</>,
    buildDetails: (e) => {
      const rows = Array.isArray(e.details.rows)
        ? (e.details.rows as { employee_name?: string; amount?: number; pay_date?: string | null }[])
        : [];
      return (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          {rows.map((r, i) => (
            <p key={i}>
              {r.employee_name ?? "Сотрудник"}: {money(Number(r.amount ?? 0))}
              {r.pay_date ? ` · ${formatDate(r.pay_date)}` : " · без дня"}
            </p>
          ))}
          <p>Попали в график выплат после формирования плана</p>
        </div>
      );
    },
  },
  "payroll.payout_plan.days_moved": {
    icon: CalendarCheck,
    iconClass: INFO,
    buildHeadline: () => <>дни выплат перенесены по графику</>,
    buildDetails: (e) => {
      const moves = Array.isArray(e.details.moves)
        ? (e.details.moves as { employee_name?: string; from?: string | null; to?: string | null }[])
        : [];
      const day = (d: string | null | undefined) => (d ? formatDate(d) : "без дня");
      return (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          {moves.map((m, i) => (
            <p key={i}>{m.employee_name ?? "Сотрудник"}: {day(m.from)} → {day(m.to)}</p>
          ))}
        </div>
      );
    },
  },
  "payroll.payout_plan.handed_out": {
    icon: HandCoins,
    iconClass: CREATED,
    buildHeadline: (e) => <>{handOutPhrase("payroll.payout_plan.handed_out", e.details)}</>,
    buildDetails: () => <p className="text-xs text-muted-foreground">На рабочей станции · отметка о выдаче на руки</p>,
  },
  "payroll.payout_plan.hand_out_cancelled": {
    icon: Undo2,
    iconClass: NEUTRAL,
    buildHeadline: (e) => <>{handOutPhrase("payroll.payout_plan.hand_out_cancelled", e.details)}</>,
    buildDetails: () => <p className="text-xs text-muted-foreground">На рабочей станции</p>,
  },
  "payroll.payout_alert.resolved": {
    icon: CheckCheck,
    iconClass: NEUTRAL,
    buildHeadline: () => <>закрыл(а) карточку выплат «Всё верно»</>,
    buildDetails: (e) =>
      typeof e.details.title === "string" ? <p className="text-xs text-muted-foreground">{e.details.title}</p> : null,
  },
  "payroll.payout_settings.updated": {
    icon: Settings2,
    iconClass: INFO,
    buildHeadline: () => <>изменил(а) график выплат</>,
    buildDetails: (e) => (
      <p className="text-xs text-muted-foreground">
        {typeof e.details.auto_issue === "boolean"
          ? (e.details.auto_issue ? "Автовыдача в 14:00 включена" : "Автовыдача в 14:00 выключена")
          : <>Минимум в кэшбоксе {money(e.details.min_cash)}</>}
        {e.details.chat_id !== e.details.previous_chat_id && <> · чат менеджеров изменён</>}
        {Number(e.details.assignments) > 0 && <> · графиков сотрудников изменено: {Number(e.details.assignments)}</>}
      </p>
    ),
  },
  "payroll.kpi_terms.changed": {
    icon: Target,
    iconClass: INFO,
    buildHeadline: (e) => <>изменил(а) условия KPI должности «{String(e.details.role_name ?? "")}»</>,
    buildDetails: (e) => {
      const items = Array.isArray(e.details.after) ? (e.details.after as { label?: string }[]) : [];
      return (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          <p>С {monthName(e.details.valid_from)} · {typeof e.details.reason === "string" ? e.details.reason : ""}</p>
          {items.length > 0 && <p>{items.map((i) => i.label ?? "").filter(Boolean).join(", ")}</p>}
        </div>
      );
    },
  },
  "payroll.kpi.saved": {
    icon: Target,
    iconClass: CREATED,
    buildHeadline: (e) => <>подвёл(а) итоги KPI: {String(e.details.employee_name ?? "сотрудник")}</>,
    buildDetails: (e) => (
      <p className="text-xs text-muted-foreground">
        За {monthName(e.details.month)} · {money(e.details.total)}
        {e.details.before_total != null && <> · было {money(e.details.before_total)}</>}
        {manualChanges(e.details).map((c) => <span key={c}> · {c}</span>)}
        {Object.values((e.details.positions ?? {}) as Record<string, string[]>).flat().length > 0 && (
          <> · позиции: {Object.values(e.details.positions as Record<string, string[]>).flat().join(", ")}</>
        )}
      </p>
    ),
  },
  "sales.plan.alcohol_set": {
    icon: Wine,
    iconClass: INFO,
    buildHeadline: (e) => <>{e.details.after == null ? "убрал(а) план продаж алкоголя" : "задал(а) план продаж алкоголя"}</>,
    buildDetails: (e) => (
      <p className="text-xs text-muted-foreground">
        На {monthName(e.details.month)} · {money(e.details.after)}
        {e.details.before != null && <> · было {money(e.details.before)}</>}
        {e.details.suggested != null && <> · предложение {money(e.details.suggested)}</>}
        {e.details.price_increase_percent != null && <> · цены +{String(e.details.price_increase_percent)}%</>}
      </p>
    ),
  },
};

type KpiOverrideDetail = { amount?: number; counted?: boolean };
/** Ручные значения KPI, изменённые этим сохранением: «Инвентаризация: 7 000 → 10 000 ₽», «План: засчитан вручную». */
function manualChanges(details: Record<string, unknown>): string[] {
  const after = (details.overrides ?? {}) as Record<string, KpiOverrideDetail>;
  const before = (details.before_overrides ?? {}) as Record<string, KpiOverrideDetail>;
  const lines = Array.isArray(details.lines) ? (details.lines as { id?: string; label?: string; type?: string }[]) : [];
  const out: string[] = [];
  for (const id of new Set([...Object.keys(after), ...Object.keys(before)])) {
    const a = after[id];
    const b = before[id];
    const label = lines.find((l) => l.id === id)?.label ?? id;
    if (a?.amount !== b?.amount) out.push(a?.amount !== undefined ? `${label}: ${b?.amount !== undefined ? `${money(b.amount)} → ` : "сумма вручную "}${money(a.amount)}` : `${label}: сумма по условиям`);
    if (a?.counted !== b?.counted)
      out.push(a?.counted === undefined ? `${label}: расчёт автоматический` : `${label}: ${a.counted ? "засчитан" : "не засчитан"} вручную`);
  }
  return out;
}
