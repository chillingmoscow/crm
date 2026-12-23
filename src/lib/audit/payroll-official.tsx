import { ArrowRightLeft, Banknote, BriefcaseBusiness, CircleSlash, Pencil, Trash2, UserMinus } from "lucide-react";
import type { ReactNode } from "react";

import type { AuditEvent } from "@/lib/audit/list";
import type { AuditEventSpec } from "./format";
import { formatMoney } from "@/lib/format/amount";
import { docNumber } from "@/lib/format/number";
import { formatAuditDate as formatDate } from "./labels";

// Официальное трудоустройство (карточка сотрудника): оформление, исправление
// данных, оклад по договору, официальное увольнение, отмена. Пишет команда
// базы payroll_official_command (миграция 383), увольнение в приложении —
// staff_begin_termination (385, details.source = 'termination').
// Официальные выплаты (384): ручное проведение, разбор и пропуск карточки
// «На разбор», смена расчётного счёта; запуск крона — маршрут
// /api/cron/payroll-official. «Платит агентство» (398): details.agency у
// оформления, оклада и записи «Получено через агентство».

const INFO = "text-brand bg-brand/10";
const CREATED = "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400";
const NEUTRAL = "text-muted-foreground bg-muted";
const DANGER = "text-destructive bg-destructive/10";

function employee(e: AuditEvent): ReactNode {
  return <> · {String(e.details.employee_name ?? "Сотрудник")}</>;
}

function money(value: unknown): string {
  const n = Number(value);
  if (value == null || !Number.isFinite(n)) return "—";
  return formatMoney(n, "RUB", 2);
}

function contract(e: AuditEvent): string | null {
  const number = typeof e.details.contract_number === "string" ? e.details.contract_number : null;
  const date = typeof e.details.contract_date === "string" ? e.details.contract_date : null;
  if (!number && !date) return null;
  return ["Договор", number ? docNumber(number) : null, date ? `от ${formatDate(date)}` : null].filter(Boolean).join(" ");
}

const MONTHS = [
  "январь", "февраль", "март", "апрель", "май", "июнь",
  "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь",
];

/** «ноябрь 2026» из `2026-11-01`. */
function monthName(value: unknown): string {
  const text = typeof value === "string" ? value : "";
  const m = /^(\d{4})-(\d{2})/.exec(text);
  if (!m) return text;
  return `${MONTHS[Number(m[2]) - 1] ?? m[2]} ${m[1]}`;
}

/** Почему месяц ушёл на разбор — как карточка «На разбор». */
const REASONS: Record<string, string> = {
  final_month: "окончательный расчёт",
  no_bank_account: "не был выбран расчётный счёт",
  no_category: "у должности не было статьи ФОТ",
  inactive: "уволен без даты официального увольнения",
  missed_month: "месяц не был проведён автоматически",
};

const agencyOf = (e: AuditEvent) => e.details.agency === true;

function Payment({ e }: { e: AuditEvent }) {
  const reason = typeof e.details.reason === "string" ? REASONS[e.details.reason] : undefined;
  return (
    <div className="space-y-0.5 text-xs text-muted-foreground">
      <p>
        {agencyOf(e)
          ? `За ${monthName(e.details.month)} · получено через агентство ${money(e.details.gross)}`
          : `За ${monthName(e.details.month)} · на руки ${money(e.details.net)} · НДФЛ ${money(e.details.tax)}`}
      </p>
      <p>
        {e.details.bank_name ? `Счёт «${String(e.details.bank_name)}» · ` : ""}дата {formatDate(e.details.date)}
      </p>
      {reason && <p>Карточка: {reason}</p>}
    </div>
  );
}

const FIELDS: Record<string, string> = {
  starts_on: "Дата оформления",
  position: "Должность по договору",
  contract_number: "Номер договора",
  contract_date: "Дата договора",
  contract_path: "Трудовой договор",
  agency: "Платит агентство",
};

function fieldValue(field: string, value: unknown): string {
  if (field === "agency") return value === true ? "да" : "нет";
  if (value === null || value === undefined || value === "") return "—";
  if (field === "starts_on" || field === "contract_date") return formatDate(value);
  if (field === "contract_path") return "файл прикреплён";
  return String(value);
}

function Changes({ e }: { e: AuditEvent }) {
  const changes = Array.isArray(e.details.changes) ? (e.details.changes as Record<string, unknown>[]) : [];
  if (!changes.length) return null;
  return (
    <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
      {changes.map((c, i) => {
        const field = String(c.field);
        return (
          <li key={`${field}-${i}`} className="leading-snug">
            <span className="text-foreground">{FIELDS[field] ?? field}:</span>{" "}
            <span className="line-through">{fieldValue(field, c.old)}</span>
            {" → "}
            <span className="font-medium text-foreground">{fieldValue(field, c.new)}</span>
          </li>
        );
      })}
    </ul>
  );
}

export const payrollOfficialAuditSpecs: Record<string, AuditEventSpec> = {
  "payroll.official_run.created": {
    icon: Banknote,
    iconClass: INFO,
    buildHeadline: () => <>автоматически обработана официальная зарплата</>,
    buildDetails: (e) => {
      const errors = Array.isArray(e.details.errors) ? e.details.errors.length : 0;
      const failed = typeof e.details.error === "string" ? e.details.error : null;
      return (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          <p>
            За {String(e.details.month ?? "").slice(0, 7)} · проведено {Number(e.details.posted) || 0} на {money(e.details.amount)}
            {Number(e.details.agency) > 0 && <> · из них через агентство {Number(e.details.agency)}</>}
            {Number(e.details.review) > 0 && <> · на разбор {Number(e.details.review)}</>}
          </p>
          {failed && <p className="text-destructive">Ошибка заведения: {failed}</p>}
          {errors > 0 && <p className="text-destructive">Ошибок по сотрудникам: {errors}</p>}
        </div>
      );
    },
  },
  "payroll.official_payment.created": {
    icon: Banknote,
    iconClass: CREATED,
    buildHeadline: (e) =>
      agencyOf(e) ? <>отметил(а) получение через агентство{employee(e)}</> : <>провёл(а) официальную выплату{employee(e)}</>,
    buildDetails: (e) => <Payment e={e} />,
  },
  "payroll.official_month.resolved": {
    icon: Banknote,
    iconClass: CREATED,
    buildHeadline: (e) =>
      agencyOf(e) ? (
        <>разобрал(а) официальную часть и отметил(а) получение через агентство{employee(e)}</>
      ) : (
        <>разобрал(а) официальную часть и провёл(а) выплату{employee(e)}</>
      ),
    buildDetails: (e) => <Payment e={e} />,
  },
  "payroll.official_month.skipped": {
    icon: CircleSlash,
    iconClass: NEUTRAL,
    buildHeadline: (e) => <>пропустил(а) официальную выплату{employee(e)}</>,
    buildDetails: (e) => {
      const reason = typeof e.details.reason === "string" ? REASONS[e.details.reason] : undefined;
      return (
        <p className="text-xs text-muted-foreground">
          За {monthName(e.details.month)}
          {e.details.gross != null ? ` · оклад ${money(e.details.gross)}` : ""}
          {reason ? ` · ${reason}` : ""}
        </p>
      );
    },
  },
  "payroll.official_payment.account_changed": {
    icon: ArrowRightLeft,
    iconClass: INFO,
    buildHeadline: (e) => (
      <>
        перенёс(ла) официальные выплаты на счёт «{String(e.details.bank_name ?? "")}»
      </>
    ),
    buildDetails: (e) => {
      const payments = Array.isArray(e.details.payments) ? (e.details.payments as Record<string, unknown>[]) : [];
      if (!payments.length) return null;
      return (
        <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
          {payments.map((p, i) => (
            <li key={`${String(p.payment_id ?? i)}`} className="leading-snug">
              {String(p.employee_name ?? "Сотрудник")} · за {monthName(p.month)} · {money(p.amount)}
            </li>
          ))}
        </ul>
      );
    },
  },
  "payroll.official_employment.created": {
    icon: BriefcaseBusiness,
    iconClass: CREATED,
    buildHeadline: (e) => <>оформил(а) официально{employee(e)}</>,
    buildDetails: (e) => (
      <div className="space-y-0.5 text-xs text-muted-foreground">
        <p>
          С {formatDate(e.details.starts_on)} · {String(e.details.position ?? "")} ·{" "}
          {agencyOf(e) ? `через агентство, получает в месяц ${money(e.details.gross)}` : `оклад ${money(e.details.gross)}`}
        </p>
        {contract(e) && <p>{contract(e)}</p>}
      </div>
    ),
  },
  "payroll.official_employment.updated": {
    icon: Pencil,
    iconClass: INFO,
    buildHeadline: (e) => <>исправил(а) данные официального оформления{employee(e)}</>,
    buildDetails: (e) => <Changes e={e} />,
  },
  "payroll.official_salary.created": {
    icon: Banknote,
    iconClass: INFO,
    buildHeadline: (e) =>
      agencyOf(e) ? <>изменил(а) сумму в месяц через агентство{employee(e)}</> : <>изменил(а) оклад по договору{employee(e)}</>,
    buildDetails: (e) => (
      <div className="space-y-0.5 text-xs text-muted-foreground">
        <p>
          С {formatDate(e.details.valid_from)}:{" "}
          {e.details.previous_gross != null ? `${money(e.details.previous_gross)} → ` : ""}
          {money(e.details.gross)}
        </p>
        {e.details.document_path ? <p>Допсоглашение прикреплено</p> : null}
      </div>
    ),
  },
  "payroll.official_employment.ended": {
    icon: UserMinus,
    iconClass: NEUTRAL,
    buildHeadline: (e) => <>уволил(а) официально{employee(e)}</>,
    buildDetails: (e) => (
      <p className="text-xs text-muted-foreground">
        Дата увольнения {formatDate(e.details.ends_on)}
        {e.details.previous_ends_on ? ` (была ${formatDate(e.details.previous_ends_on)})` : ""}
        {e.details.source === "termination" ? " · поставлена при увольнении из заведения" : ""}
      </p>
    ),
  },
  "payroll.official_employment.cancelled": {
    icon: Trash2,
    iconClass: DANGER,
    buildHeadline: (e) => <>отменил(а) официальное оформление{employee(e)}</>,
    buildDetails: (e) => (
      <p className="text-xs text-muted-foreground">
        С {formatDate(e.details.starts_on)}
        {e.details.ends_on ? ` по ${formatDate(e.details.ends_on)}` : ""} · {String(e.details.position ?? "")}
      </p>
    ),
  },
};
