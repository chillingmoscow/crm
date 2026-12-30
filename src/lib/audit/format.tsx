import {
  Activity,
  AlertTriangle,
  Archive,
  ArrowLeftRight,
  ArrowRightFromLine,
  BookOpen,
  Boxes,
  Building2,
  CircleArrowUp,
  CreditCard,
  Crown,
  ArrowDownToLine,
  Split,
  FileEdit,
  FilePlus2,
  IdCard,
  Key,
  Landmark,
  Layers,
  Lock,
  LockOpen,
  Mail,
  MailCheck,
  MailX,
  Pencil,
  RotateCcw,
  Send,
  Settings2,
  ShieldPlus,
  ShieldX,
  Store,
  Tag,
  Trash2,
  UserMinus,
  UserPlus,
  type LucideIcon,
  BellRing,
  CheckCheck,
  CheckCircle2,
} from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import type { AuditEntitySnapshot, AuditEvent } from "@/lib/audit/list";
import { auditFallbackHeadline, formatAuditDate as formatDate } from "./labels";
import {guestAuditSpecs} from "./guests";
import { crmHallAuditSpecs } from "./crm-hall";
import { workstationAuditSpecs } from "./workstations";
import { candidateAuditSpecs } from "./candidates";
import { catalogAuditSpecs } from "./catalog";
import { scheduleAuditSpecs } from "./schedule";
import { financeDirectoryAuditSpecs } from "./finance-directory";
import { financeRecurringAuditSpecs } from "./finance-recurring";
import { bankReconciliationAuditSpecs } from "./bank-reconciliation";
import { writeoffAuditSpecs } from "./writeoffs";
import { stockActAuditSpecs } from "./stock-acts";
import { payrollOfficialAuditSpecs } from "./payroll-official";
import { payrollPayoutAuditSpecs } from "./payroll-payout";
import { checkInPhrase } from "./payroll-attendance-text";
import { ChangeLines } from "./change-lines";
import { countRu } from "@/lib/format/plural";
import { formatMoney } from "@/lib/format/amount";
import { docNumber } from "@/lib/format/number";
import { monthLabel } from "@/lib/sales/format";

/** Строки под событием «изменил(а) группы счетов». */
function BankAccountGroupLines({ details }: { details: Record<string, unknown> }) {
  // Элементы — `{ id, name }` (строкой — на всякий случай для ручных записей).
  const names = (v: unknown) =>
    Array.isArray(v)
      ? v.flatMap((x) => {
          if (typeof x === "string") return [x];
          const name = (x as { name?: unknown } | null)?.name;
          return typeof name === "string" ? [name] : [];
        })
      : [];
  const quoted = (list: string[]) => list.map((n) => `«${n}»`).join(", ");
  const created = names(details.created);
  const deleted = names(details.deleted);
  const renamed = Array.isArray(details.renamed)
    ? details.renamed.flatMap((r) => {
        const o = r as Record<string, unknown>;
        return typeof o.from === "string" && typeof o.to === "string" ? [{ from: o.from, to: o.to }] : [];
      })
    : [];
  const lines: ReactNode[] = [];
  if (created.length) lines.push(<>{created.length === 1 ? "Добавлена" : "Добавлены"}: {quoted(created)}</>);
  for (const r of renamed)
    lines.push(
      <>
        Переименована: <span className="line-through">«{r.from}»</span> →{" "}
        <span className="font-medium text-foreground">«{r.to}»</span>
      </>,
    );
  if (deleted.length) lines.push(<>{deleted.length === 1 ? "Удалена" : "Удалены"}: {quoted(deleted)}</>);
  if (details.reordered === true) lines.push(<>Изменён порядок групп</>);
  if (lines.length === 0) return null;
  return (
    <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
      {lines.map((line, i) => (
        <li key={i} className="leading-snug">
          {line}
        </li>
      ))}
    </ul>
  );
}

/** Заголовок KB-страницы в фразе события: кликабельная ссылка, если
 *  страница ещё существует и не в корзине; иначе — просто выделенный
 *  текст (как в бывшем KB-журнале, но без превью). */
/** План продаж: «Ноябрь 2026 · 4 000 000 ₽ → 4 500 000 ₽». */
function SalesPlanDetails({ details }: { details: Record<string, unknown> }) {
  const month = String(details.month ?? "");
  return (
    <p className="text-xs text-muted-foreground">
      {/^\d{4}-\d{2}/.test(month)
        ? monthLabel(month).replace(/^./, (c) => c.toUpperCase())
        : "Месяц"}{" "}
      ·{" "}
      {details.before != null && <>{formatAmount(details.before)} → </>}
      {details.after != null ? formatAmount(details.after) : "без плана"}
    </p>
  );
}

/** План месяца v2: оборот и доля алкоголя, было → стало. */
function SalesMonthPlanDetails({ details }: { details: Record<string, unknown> }) {
  const month = String(details.month ?? "");
  const side = (v: unknown) => (v && typeof v === "object" ? (v as { turnover?: unknown; alcohol_share?: unknown }) : {});
  const before = side(details.before), after = side(details.after);
  const share = (v: unknown) => (v == null ? "—" : `${Number(v).toLocaleString("ru-RU")}%`);
  return (
    <div className="space-y-0.5 text-xs text-muted-foreground">
      <p>{/^\d{4}-\d{2}/.test(month) ? monthLabel(month).replace(/^./, (c) => c.toUpperCase()) : "Месяц"}</p>
      <p>Оборот: {before.turnover != null ? <>{formatAmount(before.turnover)} → </> : null}{after.turnover != null ? formatAmount(after.turnover) : "без плана"}</p>
      <p>Доля алкоголя: {before.alcohol_share != null ? <>{share(before.alcohol_share)} → </> : null}{share(after.alcohol_share)}</p>
    </div>
  );
}

function KbPageTitle({ event, text }: { event: AuditEvent; text: string }) {
  const label = `«${text || "Без названия"}»`;
  const e = event.entity;
  if (e && e.type === "kb_page" && e.slug) {
    // Notion-style: страница в корзине тоже кликабельна — ведёт на
    // read-only просмотр (`/knowledge/<slug>` сам отдаёт баннер «в
    // корзине»). Удалённая — серая + зачёркнутая, чтобы статус был
    // считываем с одного взгляда.
    const deleted = e.deleted_at !== null;
    return (
      <Link
        href={`/knowledge/${e.slug}`}
        className={
          deleted
            ? "font-medium text-muted-foreground line-through decoration-muted-foreground/40 underline-offset-2 hover:decoration-muted-foreground"
            : "font-medium text-foreground underline-offset-2 hover:underline"
        }
      >
        {label}
      </Link>
    );
  }
  return <strong className="font-medium">{label}</strong>;
}

export interface AuditEventSpec {
  icon: LucideIcon;
  iconClass: string;
  /** Главная фраза события: «уволил(а) Петю Иванова. Причина: прогул».
   *  Для staff-* событий имя сотрудника (из event.entity) встраивается в
   *  фразу — без этого в общем журнале «уволил(а). Причина: …» непонятно
   *  про кого. На таб-странице самого сотрудника видеть собственное имя
   *  чуть избыточно, но это меньшее зло за читабельность. */
  buildHeadline: (event: AuditEvent) => ReactNode;
  /** Опциональный «детальный» блок под фразой — обычно diff-список
   *  изменений для profile/account_details событий. */
  buildDetails?: (event: AuditEvent) => ReactNode | null;
}



function formatAmount(value: unknown, currency: string = "RUB"): string {
  const num = typeof value === "number" ? value : Number(value);
  if (Number.isNaN(num)) return String(value);
  return formatMoney(num, currency || "RUB", 2);
}

function txTypeLabel(type: string | undefined): string {
  switch (type) {
    case "income":
      return "поступление";
    case "expense":
      return "списание";
    case "transfer":
      return "перевод";
    default:
      return type ?? "операция";
  }
}

function txNameFromEvent(event: AuditEvent): string {
  if (event.entity && event.entity.type === "transaction") {
    return `#${event.entity.public_id}`;
  }
  const publicId = event.details.public_id;
  return publicId ? `#${publicId}` : "транзакция";
}

function TxRef({ event }: { event: AuditEvent }) {
  return <strong className="font-medium">{txNameFromEvent(event)}</strong>;
}

function bankAccountName(event: AuditEvent): string {
  if (event.entity && event.entity.type === "bank_account") return event.entity.name;
  return (event.details.name as string) || "счёт";
}

function categoryName(event: AuditEvent): string {
  if (event.entity && event.entity.type === "finance_category") return event.entity.name;
  return (event.details.name as string) || "статья";
}

/** « «Название»» у правила разнесения, если название есть. */
function postingRuleTitle(event: AuditEvent): ReactNode {
  const name = event.details.name;
  return typeof name === "string" && name ? (
    <>
      {" "}
      <strong className="font-medium">«{name}»</strong>
    </>
  ) : null;
}

/** Правило словами, как в списке правил: «Если … → …». */
function postingRulePhrase(event: AuditEvent): ReactNode {
  const phrase = event.details.phrase;
  return typeof phrase === "string" && phrase ? (
    <p className="text-sm text-muted-foreground">{phrase}</p>
  ) : null;
}

function counterpartyName(event: AuditEvent): string {
  if (event.entity && event.entity.type === "counterparty") return event.entity.name;
  return (event.details.name as string) || "контрагент";
}

function venueName(event: AuditEvent): string {
  if (event.entity && event.entity.type === "venue") return event.entity.name;
  return (event.details.name as string) || "заведение";
}

function legalEntityName(event: AuditEvent): string {
  if (event.entity && event.entity.type === "legal_entity") return event.entity.name;
  return (event.details.name as string) || "юрлицо";
}

function accountName(event: AuditEvent): string {
  if (event.entity && event.entity.type === "account") return event.entity.name;
  return (event.details.name as string) || "аккаунт";
}

function staffName(entity: AuditEntitySnapshot | null): string | null {
  if (!entity || entity.type !== "staff") return null;
  const name = [entity.first_name, entity.last_name]
    .filter(Boolean)
    .join(" ")
    .trim();
  return name || "Без имени";
}

function StaffName({ event }: { event: AuditEvent }) {
  const name = staffName(event.entity);
  if (!name) return <em className="text-muted-foreground">этого сотрудника</em>;
  return <strong className="font-medium">{name}</strong>;
}

/** Сотрудник или подменный: у подменного нет учётной записи, имя — в самой записи. */
function ChatPersonName({ event }: { event: AuditEvent }) {
  if (staffName(event.entity) || typeof event.details.name !== "string") return <StaffName event={event} />;
  return <strong className="font-medium">{event.details.name}</strong>;
}

/** Имя роли — приоритет live snapshot, fallback на event.details
 *  (для удалённых ролей). */
function roleNameFromEvent(event: AuditEvent): string {
  if (event.entity && event.entity.type === "role") return event.entity.name;
  const fromDetails =
    (event.details.new_name as string) ??
    (event.details.name as string) ??
    (event.details.role_name as string);
  return fromDetails || "роль";
}

function RoleName({ event }: { event: AuditEvent }) {
  return <strong className="font-medium">«{roleNameFromEvent(event)}»</strong>;
}

/** Имя подразделения — приоритет live snapshot, fallback на event.details. */
function departmentNameFromEvent(event: AuditEvent): string {
  if (event.entity && event.entity.type === "department") return event.entity.name;
  const fromDetails =
    (event.details.new_name as string) ?? (event.details.name as string);
  return fromDetails || "подразделение";
}

function DepartmentName({ event }: { event: AuditEvent }) {
  return (
    <strong className="font-medium">«{departmentNameFromEvent(event)}»</strong>
  );
}

/** Email приглашения. Live snapshot отсутствует если приглашение уже
 *  удалено / принято — берём из payload, который тригер всегда пишет. */
function invitationEmailFromEvent(event: AuditEvent): string {
  if (event.entity && event.entity.type === "invitation") return event.entity.email;
  return (event.details.email as string) || "—";
}

function InvitationEmail({ event }: { event: AuditEvent }) {
  return <strong className="font-medium">{invitationEmailFromEvent(event)}</strong>;
}

function payrollAdjustmentSpec(verb: string, icon: LucideIcon): AuditEventSpec {
  return {
    icon,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => {
      const label = e.action_code.endsWith(".photo_added") || e.action_code.endsWith(".comment_reviewed") ? "к записи" : ({allowance: "надбавку за месяц", bonus: "премию", deduction: "штраф", warning: "предупреждение"} as Record<string, string>)[String(e.details.kind)] ?? "начисление";
      const month = String(e.details.business_date ?? "").slice(0, 7);
      return <>{verb} <Link className="font-medium hover:underline" href={`/people/payroll?entry=${e.entity_id}&month=${month}`}>
        {label}</Link> · {String(e.details.employee_name ?? "Сотрудник")}</>;
    },
    buildDetails: (e) => <>
      {e.details.amount != null && e.details.kind !== "warning" && <p className="text-xs text-muted-foreground">{formatDate(e.details.business_date)} · {e.details.medium === "bonus" ? `${String(e.details.amount)} б.` : formatAmount(e.details.amount)}</p>}
      {e.details.reason != null && <p className="text-xs text-muted-foreground">{String(e.details.reason)}</p>}
      <ChangeLines details={e.details} />
      {e.details.delete_reason != null && <p className="text-xs text-muted-foreground">Причина удаления: {String(e.details.delete_reason)}</p>}
    </>,
  };
}

function payrollTransferSpec(verb: string): AuditEventSpec {
  return {
    icon: ArrowLeftRight, iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => <>{verb} <Link className="font-medium hover:underline" href={`/people/payroll?month=${String(e.details.from_month).slice(0,7)}&transfer=${e.entity_id}`}>перенос остатка</Link> · {String(e.details.employee_name ?? "Сотрудник")}</>,
    buildDetails: (e) => {
      const month = (value: unknown) => new Date(`${String(value)}T12:00:00Z`).toLocaleDateString("ru-RU", {month:"long",year:"numeric",timeZone:"UTC"});
      return <div className="space-y-1 text-xs text-muted-foreground"><p>{formatAmount(e.details.amount)} · {month(e.details.from_month)} → {month(e.details.to_month)}</p><p>{String(e.details.reason ?? "")}</p></div>;
    },
  };
}

const SPECS: Record<string, AuditEventSpec> = {
  ...guestAuditSpecs,
  ...crmHallAuditSpecs,
  ...workstationAuditSpecs,
  ...catalogAuditSpecs,
  ...scheduleAuditSpecs,
  ...financeDirectoryAuditSpecs,
  ...financeRecurringAuditSpecs,
  ...bankReconciliationAuditSpecs,
  ...writeoffAuditSpecs,
  ...stockActAuditSpecs,
  ...payrollOfficialAuditSpecs,
  ...payrollPayoutAuditSpecs,
  "integration.updated": {
    icon: Settings2, iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => <>изменил(а) настройки интеграции{e.details.provider === "quickresto" ? " Quick Resto" : e.details.provider === "adesk" ? " Adesk" : e.details.provider === "telegram" ? " Telegram" : e.details.provider === "office_codes" ? " «Коды замка»" : e.details.provider === "bot" ? " «Telegram-бот гостей»" : e.details.provider === "bank" ? " «Банки»" : ""}</>,
    buildDetails: (e) => <>
      {e.details.provider === "telegram" && <p className="text-xs text-muted-foreground">Бот: @{String(e.details.bot_username ?? "")} · Найм: {String(e.details.chat_id ?? "")} · Новые анкеты: {String(e.details.candidate_chat_id || e.details.chat_id || "")}</p>}
      {e.details.provider === "office_codes" && <p className="text-xs text-muted-foreground">{Number(e.details.imported_rows ?? 0) > 0 ? `Добавлено строк: ${Number(e.details.imported_rows)}` : "Учёт кодов включён для заведения"}</p>}
      {e.details.provider === "bot" && <p className="text-xs text-muted-foreground">{e.details.action === "resync" ? "Гости бота загружаются заново" : <>Опрос бота {e.details.enabled ? "включён" : "выключен"}{e.details.key_changed ? ", ключ заменён" : ""}</>}</p>}
      {e.details.provider === "bank" && <p className="text-xs text-muted-foreground">{e.details.bank === "sber" ? "Сбер" : "Т‑Банк"}: {({ connected: "счёт подключён", keys_changed: "ключи заменены", paused: "загрузка приостановлена", resumed: "загрузка возобновлена", start_changed: "изменена дата начала выписки", disconnected: "счёт отключён" } as Record<string, string>)[String(e.details.action)] ?? "изменено"}</p>}
      {typeof e.details.backoffice_configured === "boolean" && <p className="text-xs text-muted-foreground">Доступ к бэк-офису: {e.details.backoffice_configured ? "настроен" : "не настроен"}</p>}
      {typeof e.details.bonus_writes === "boolean" && <p className="text-xs text-muted-foreground">Бонусные списания: {e.details.bonus_writes ? "включены" : "выключены"}</p>}
    </>,
  },
  ...Object.fromEntries(
    Object.entries({
      created: "добавил(а) комментарий к смене",
      updated: "изменил(а) комментарий к смене",
      deleted: "удалил(а) комментарий к смене",
      restored: "восстановил(а) комментарий к смене",
      imported: "перенёс(ла) комментарий из Glide",
      source_updated: "обновил(а) комментарий из Glide",
    }).map(([action, verb]) => [
      `sales.comment.${action}`,
      {
        icon: FilePlus2,
        iconClass: "text-brand bg-brand/10",
        buildHeadline: (e: AuditEvent) => (
          <>
            {verb} ·{" "}
            <Link
              className="text-brand hover:underline"
              href={`/sales/additional?day=${String(e.details.business_date)}&tab=comments`}
            >
              {formatDate(e.details.business_date)}
            </Link>
          </>
        ),
      },
    ]),
  ),
  "sales.day_archive.imported": {
    icon: FilePlus2,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>перенёс(ла) архив смен и обсуждений</>,
    buildDetails: (e) => (
      <p className="text-xs text-muted-foreground">
        Смен: {Number(e.details.days ?? 0)} · строк команды:{" "}
        {Number(e.details.members ?? 0)} · комментариев:{" "}
        {Number(e.details.comments ?? 0)}
      </p>
    ),
  },
  "stock.writeoffs.refresh_requested": {
    icon: RotateCcw, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>запросил(а) обновление списаний</>,
    buildDetails: e => <p className="text-xs text-muted-foreground">Месяц: {String(e.details.month ?? "").slice(0,7)}</p>,
  },
  "stock.deductions.rules_saved": {
    icon: Settings2, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>изменил(а) правила инвентаризации и удержаний</>,
    buildDetails: e => <div className="space-y-1 text-xs text-muted-foreground"><p>Версия {Number(e.details.version??0)} · действует с {formatDate(e.details.valid_from)}</p><p>{String(e.details.reason??'')}</p></div>,
  },
  "finance.supply.rules_saved": {
    icon: Settings2, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>изменил(а) настройки чтения поставок</>,
    buildDetails: e => <div className="text-xs text-muted-foreground"><p>Версия {Number(e.details.version??0)}</p><p>{String(e.details.reason??'')}</p></div>,
  },
  "finance.supply.payment_linked": {
    icon: FilePlus2, iconClass: "text-brand bg-brand/10",
    buildHeadline: e => <>связал(а) расход с накладной «{String(e.details.number ?? "")}»</>,
    buildDetails: e => <p className="text-xs text-muted-foreground">{formatAmount(Number(e.details.amountCents ?? 0) / 100)} · {String(e.details.reason ?? "")}</p>,
  },
  "finance.supply.payment_updated": {
    icon: Pencil, iconClass: "text-brand bg-brand/10",
    buildHeadline: e => <>изменил(а) оплату накладной «{String(e.details.number ?? "")}»</>,
    buildDetails: e => <p className="text-xs text-muted-foreground">{formatAmount(Number(e.details.beforeCents ?? 0) / 100)} → {formatAmount(Number(e.details.amountCents ?? 0) / 100)} · {String(e.details.reason ?? "")}</p>,
  },
  "finance.supply.payment_unlinked": {
    icon: Pencil, iconClass: "text-brand bg-brand/10",
    buildHeadline: e => <>убрал(а) связь расхода с накладной «{String(e.details.number ?? "")}»</>,
    buildDetails: e => <p className="text-xs text-muted-foreground">{String(e.details.reason ?? "")}</p>,
  },
  "finance.supply.read_requested": {
    icon: RotateCcw, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>запросил(а) обновление накладных</>,
  },
  "finance.supply.source_updated": {
    icon: FilePlus2, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>обновил(а) накладные из Quick Resto</>,
    buildDetails: e => <p className="text-xs text-muted-foreground">Накладных: {Number(e.details.rows??0)} · добавлено: {Number(e.details.created??0)} · изменено: {Number(e.details.changed??0)}</p>,
  },
  "finance.settlement.settings_saved": {
    icon: Settings2, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>изменил(а) правила поступлений из Quick Resto</>,
    buildDetails: e => <div className="text-xs text-muted-foreground"><p>Версия {Number(e.details.version??0)}</p><p>{String(e.details.reason??'')}</p></div>,
  },
  "finance.execution.rules_saved": {
    icon: Settings2, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>изменил(а) режим проведения финансовых операций</>,
    buildDetails: e => <div className="text-xs text-muted-foreground"><p>Версия {Number(e.details.version??0)} · {e.details.enabled?`автоматически с ${formatDate(e.details.from)}`:"режим сверки"}</p><p>{String(e.details.reason??'')}</p></div>,
  },
  "finance.execution.requested": {
    icon: RotateCcw, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>повторно запустил(а) проведение операций</>,
    buildDetails: e => <p className="text-xs text-muted-foreground">{formatDate(e.details.date)} · {e.details.kind==="settlement"?"поступления":"кассовые операции"}</p>,
  },
  "finance.execution.committed": {
    icon: CreditCard, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>провёл(а) финансовые операции по смене</>,
    buildDetails: e => <p className="text-xs text-muted-foreground">{formatDate(e.details.date)} · создано {Number(e.details.created??0)} · исправлено {Number(e.details.corrected??0)} · отменено {Number(e.details.cancelled??0)}</p>,
  },
  "finance.settlement.requested": {
    icon: RotateCcw, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>запросил(а) сверку поступлений по счетам</>,
    buildDetails: e => <p className="text-xs text-muted-foreground">{formatDate(e.details.date)}</p>,
  },
  "finance.settlement.synced": {
    icon: FilePlus2, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>сохранил(а) результат чтения чеков</>,
    buildDetails: e => <p className="text-xs text-muted-foreground">{formatDate(e.details.date)} · версия {Number(e.details.version??0)} · чеков: {Number(e.details.receipts??0)}</p>,
  },
  "cash.control.rules_saved": {
    icon: Settings2, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>изменил(а) правила контроля кассы</>,
    buildDetails: e => <div className="text-xs text-muted-foreground"><p>Версия {Number(e.details.version??0)}</p><p>{String(e.details.reason??'')}</p></div>,
  },
  "cash.control.alert_sent": {
    icon: AlertTriangle, iconClass: "bg-amber-500/10 text-amber-700 dark:text-amber-400",
    buildHeadline: () => <>уведомил(а) о расхождении кассы</>,
    buildDetails: e => <p className="text-xs text-muted-foreground">{formatDate(e.details.date)} · {e.details.kind === "open" ? "открытие" : "закрытие"} · {Number(e.details.diffCents ?? 0) / 100} ₽ · получателей: {Number(e.details.recipients ?? 0)}</p>,
  },
  "cash.movement.rules_saved": {
    icon: Settings2, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>изменил(а) правила инкассаций и внесений</>,
    buildDetails: e => <div className="text-xs text-muted-foreground"><p>Версия {Number(e.details.version??0)}</p><p>{String(e.details.reason??'')}</p></div>,
  },
  "cash.movement.rules_imported": {
    icon: FilePlus2, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>перенёс(ла) прежние ручные решения по инкассациям</>,
    buildDetails: e => <p className="text-xs text-muted-foreground">Сохранено решений: {Number(e.details.decisions??0)}</p>,
  },
  "cash.movement.requested": {
    icon: RotateCcw, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>запросил(а) сверку инкассаций и внесений</>,
    buildDetails: e => <p className="text-xs text-muted-foreground">{formatDate(e.details.date)}</p>,
  },
  "cash.movement.synced": {
    icon: FilePlus2, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>обновил(а) инкассации и внесения из Quick Resto</>,
    buildDetails: e => <p className="text-xs text-muted-foreground">{formatDate(e.details.from)} — {formatDate(e.details.through)} · операций: {Number(e.details.operations??0)} · обновлено дней: {Number(e.details.days??0)}</p>,
  },
  "cash.control.requested": {
    icon: RotateCcw, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>запросил(а) контроль кассовых остатков</>,
    buildDetails: e => <p className="text-xs text-muted-foreground">{formatDate(e.details.date)}</p>,
  },
  "cash.control.synced": {
    icon: FilePlus2, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>обновил(а) кассовые остатки из Quick Resto</>,
    buildDetails: e => <p className="text-xs text-muted-foreground">{formatDate(e.details.date)} · отчётов: {Number(e.details.reports??0)} · версия {Number(e.details.version??0)}</p>,
  },
  "stock.writeoffs.synced": {
    icon: FilePlus2, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>обновил(а) журнал списаний из Quick Resto</>,
    buildDetails: e => <p className="text-xs text-muted-foreground">Актов: {Number(e.details.documents ?? 0)} · изменений: {Number(e.details.changed ?? 0)}</p>,
  },
  // Сверка номенклатуры с Quick Resto: кнопка «Синхронизировать» или фоновый
  // обработчик раз в несколько часов (тогда автора нет — «Система»). Пишется,
  // только когда позиции появились, ушли в архив или вернулись из него.
  "inventory.nomenclature.synced": {
    icon: FilePlus2, iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => <>{e.details.trigger === "schedule" ? "обновила номенклатуру из Quick Resto по расписанию" : "обновил(а) номенклатуру из Quick Resto"}</>,
    buildDetails: (e) => {
      const warnings = Array.isArray(e.details.warnings)
        ? e.details.warnings.filter((v): v is string => typeof v === "string")
        : [];
      return (
        <div className="text-xs text-muted-foreground">
          <p>Добавлено: {Number(e.details.added ?? 0)} · в архив: {Number(e.details.archived ?? 0)} · из архива: {Number(e.details.restored ?? 0)}</p>
          {warnings.map((warning) => (
            <p key={warning} className="text-amber-700 dark:text-amber-400">{warning}</p>
          ))}
        </div>
      );
    },
  },
  // Разовая загрузка проведённых актов склада из Quick Resto
  // (/dev/import-store-acts): одна строка на запуск.
  "inventory.store_acts.imported": {
    icon: FilePlus2, iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => (
      <>
        загрузил(а) проведённые акты склада из Quick Resto
        {typeof e.details.store_title === "string" ? <>: {e.details.store_title}</> : null}
      </>
    ),
    buildDetails: (e) => {
      const documents = Array.isArray(e.details.documents)
        ? e.details.documents
            .map((row) => (row && typeof row === "object" ? (row as { number?: unknown }).number : null))
            .filter((value): value is string => typeof value === "string")
        : [];
      const failed = Number(e.details.failed ?? 0);
      return (
        <div className="text-xs text-muted-foreground">
          <p>
            С {formatDate(e.details.from)} · загружено: {Number(e.details.imported ?? 0)}
            {failed > 0 ? <> · не загружено: {failed}</> : null}
          </p>
          {documents.length > 0 ? <p>{documents.join(", ")}</p> : null}
        </div>
      );
    },
  },
  "stock.writeoffs.archive_imported": {
    icon: FilePlus2, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>перенёс(ла) архив списаний</>,
    buildDetails: e => <p className="text-xs text-muted-foreground">Записей: {Number(e.details.rows ?? 0)} · Glide</p>,
  },
  "sales.additional_rules.updated": {
    icon: Settings2, iconClass: "text-brand bg-brand/10",
    buildHeadline: e => <>изменил(а) правила допродаж{e.details.department_name ? <>: {String(e.details.department_name)}</> : null}</>,
    buildDetails: e => (
      <div className="text-xs text-muted-foreground">
        <p>Действует с {formatDate(e.details.valid_from)}</p>
        <p>{String(e.details.reason ?? "")}</p>
        {Array.isArray(e.details.lines) && <p>Строк: {e.details.lines.length}</p>}
      </div>
    ),
  },
  "sales.additional.refresh_requested": {
    icon: RotateCcw, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>запросил(а) обновление допродаж</>,
    buildDetails: e => <p className="text-xs text-muted-foreground">{String(e.details.month).slice(0,7)} · отчётов: {Number(e.details.reports??0)}</p>,
  },
  "sales.additional.archive_imported": {
    icon: FilePlus2, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>перенёс(ла) архив допродаж</>,
    buildDetails: e => <p className="text-xs text-muted-foreground">Записей: {Number(e.details.days??0)} · {String(e.details.source??"Glide")}</p>,
  },
  "sales.settings.updated": {
    icon: Settings2, iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => <>{e.details.created ? "настроил(а) продажи заведения" : "изменил(а) настройки продаж"}</>,
    buildDetails: (e) => (
      <>
        <ChangeLines details={e.details} />
        {Number(e.details.other_fields ?? 0) > 0 && (
          <p className="text-xs text-muted-foreground">
            Изменены сопоставления с Quick Resto: {Number(e.details.other_fields)}
          </p>
        )}
      </>
    ),
  },
  "sales.plan.created": {
    icon: Settings2, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>задал(а) план продаж</>,
    buildDetails: (e) => <SalesPlanDetails details={e.details} />,
  },
  "sales.plan.updated": {
    icon: Settings2, iconClass: "text-brand bg-brand/10",
    // До разведения кодов создание и удаление тоже писались как `updated`.
    buildHeadline: (e) => <>{e.details.after == null ? "удалил(а) план продаж" : e.details.before == null ? "задал(а) план продаж" : "изменил(а) план продаж"}</>,
    buildDetails: (e) => <SalesPlanDetails details={e.details} />,
  },
  "sales.plan.saved": {
    icon: Settings2, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>утвердил(а) план продаж месяца</>,
    buildDetails: (e) => <SalesMonthPlanDetails details={e.details} />,
  },
  "sales.price_change.created": {
    icon: Settings2, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>записал(а) изменение цен</>,
    buildDetails: (e) => (
      <p className="text-xs text-muted-foreground">
        С {formatDate(e.details.date)} · {Number(e.details.percent) > 0 ? "+" : ""}{Number(e.details.percent).toLocaleString("ru-RU")}%
        {e.details.alcohol_percent != null ? <> · алкоголь {Number(e.details.alcohol_percent) > 0 ? "+" : ""}{Number(e.details.alcohol_percent).toLocaleString("ru-RU")}%</> : null}
        {e.details.note ? <> · {String(e.details.note)}</> : null}
      </p>
    ),
  },
  "sales.price_change.deleted": {
    icon: Settings2, iconClass: "text-muted-foreground bg-muted",
    buildHeadline: () => <>удалил(а) изменение цен</>,
    buildDetails: (e) => (
      <p className="text-xs text-muted-foreground">
        С {formatDate(e.details.date)} · {Number(e.details.percent).toLocaleString("ru-RU")}%
      </p>
    ),
  },
  "sales.seasonality.changed": {
    icon: Settings2, iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => <>{e.details.after == null ? "вернул(а) сезонность по умолчанию" : "изменил(а) сезонность заведения"}</>,
  },
  "sales.plan.deleted": {
    icon: Settings2, iconClass: "text-muted-foreground bg-muted",
    buildHeadline: () => <>удалил(а) план продаж</>,
    buildDetails: (e) => <SalesPlanDetails details={e.details} />,
  },
  "sales.statistics.refresh_requested": {
    icon: RotateCcw, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>запросил(а) обновление месячной статистики</>,
    buildDetails:e=><p className="text-xs text-muted-foreground">{e.details.to&&e.details.to!==e.details.from?`${String(e.details.from).slice(0,7)} – ${String(e.details.to).slice(0,7)} · месяцев: ${Number(e.details.months??0)}`:String(e.details.month).slice(0,7)} · отчётов: {Number(e.details.reports??0)}</p>,
  },
  "sales.statistics.archive_imported": {
    icon: FilePlus2, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>перенёс(ла) архив статистики продаж</>,
    buildDetails: e => <p className="text-xs text-muted-foreground">Месяцев: {Number(e.details.months ?? 0)} · {String(e.details.source ?? "Glide")}</p>,
  },
  "payroll.data.imported": {
    icon: FilePlus2, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>перенёс(ла) данные зарплаты</>,
    buildDetails: (e) => {
      const fields = [["employees", "Сотрудников"], ["shifts", "Смен"], ["accruals", "Начислений"], ["adjustments", "Премий и удержаний"]] as const;
      const summary = fields.filter(([key]) => typeof e.details[key] === "number").map(([key, label]) => `${label}: ${e.details[key]}`);
      return summary.length ? <p className="text-xs text-muted-foreground">{summary.join(" · ")}</p> : null;
    },
  },
  "payroll.experience.updated": {
    icon: Settings2, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>изменил(а) дату начала надбавки за стаж</>,
    buildDetails: e => <>
      <p className="text-xs text-muted-foreground">{formatDate(e.details.old)} → {formatDate(e.details.new)}</p>
      {typeof e.details.reason === "string" && <p className="text-xs text-muted-foreground">{e.details.reason}</p>}
    </>,
  },
  "kb_thread.created": {
    icon: FileEdit, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>добавил(а) обсуждение в базе знаний</>,
  },
  "kb_thread.resolved": {
    icon: FileEdit, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>завершил(а) обсуждение в базе знаний</>,
  },
  "kb_thread.unresolved": {
    icon: FileEdit, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>возобновил(а) обсуждение в базе знаний</>,
  },
  "kb_thread.deleted": {
    icon: Trash2, iconClass: "text-destructive bg-destructive/10",
    buildHeadline: () => <>удалил(а) обсуждение в базе знаний</>,
  },
  "payroll.history.imported": {
    icon: FilePlus2, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>перенёс(ла) историю зарплаты из Fees</>,
    buildDetails: (e) => {
      const summary = e.details.summary as Record<string, unknown> | undefined;
      return <p className="text-xs text-muted-foreground">{String(summary?.salary_days ?? 0)} дневных начислений · {String(summary?.payments ?? 0)} выплат · {String(summary?.transfers ?? 0)} переносов</p>;
    },
  },
  "payroll.employee.status.changed": {
    icon:Pencil,iconClass:"text-brand bg-brand/10",
    buildHeadline:e=><>изменил(а) участие в зарплатном учёте · {String(e.details.employee_name)}</>,
    buildDetails:e=><><ChangeLines details={e.details}/><p className="text-xs text-muted-foreground">{String(e.details.reason??"")}</p></>,
  },
  "payroll.casual.fired": {
    icon:UserMinus,iconClass:"text-destructive bg-destructive/10",
    buildHeadline:e=><>уволил(а) подменного · {String(e.details.employee_name??"Сотрудник")}</>,
    buildDetails:e=><p className="text-xs text-muted-foreground">{e.details.without_chats?"Не состоял в чатах Telegram":e.details.telegram_id?`Telegram ID ${String(e.details.telegram_id)}`:"Telegram ID не указан"} · сотрудник Quick Resto {e.details.quickresto_employee_id?"удаляется":"не связан"}</p>,
  },
  "payroll.casual.telegram_id_changed": {
    icon:Pencil,iconClass:"text-brand bg-brand/10",
    buildHeadline:e=><>исправил(а) Telegram ID при увольнении подменного · {String(e.details.employee_name??"Сотрудник")}</>,
    buildDetails:e=><p className="text-xs text-muted-foreground">{String(e.details.before??"—")} → {String(e.details.after??"—")} · чаты проверяются заново</p>,
  },
  "payroll.casual.chats_skipped": {
    icon:Pencil,iconClass:"text-brand bg-brand/10",
    buildHeadline:e=><>отметил(а), что уволенный подменный не состоял в чатах · {String(e.details.employee_name??"Сотрудник")}</>,
  },
  "payroll.employee.hired_on_synced": {
    icon:Pencil,iconClass:"text-brand bg-brand/10",
    buildHeadline:e=><>обновил(а) дату приёма для стажа · {String(e.details.employee_name??"Сотрудник")}</>,
    buildDetails:e=><><ChangeLines details={e.details}/><p className="text-xs text-muted-foreground">{String(e.details.reason??"")}</p></>,
  },
  "payroll.employee.converted_to_staff": {
    icon:Pencil,iconClass:"text-brand bg-brand/10",
    buildHeadline:e=><>перевёл(а) подменного в штат · {String(e.details.employee_name??"Сотрудник")}</>,
    buildDetails:e=><p className="text-xs text-muted-foreground">Смены и начисления остались при сотруднике · будущих смен перенесено: {String(e.details.moved_shifts??0)}</p>,
  },
  "payroll.attendance_source.changed": {
    icon:Pencil,iconClass:"text-brand bg-brand/10",
    buildHeadline:e=><>изменил(а) источник факта работы · {String(e.details.employee_name)}</>,
    buildDetails:e=><div className="text-xs text-muted-foreground"><p>{e.details.source==="excluded"?"Не учитывать в зарплате":e.details.source==="schedule"?"Опубликованный график":e.details.source==="workstation"?"Рабочая станция":"Quick Resto"} · с {String(e.details.valid_from)}</p><p>{String(e.details.reason??"")}</p></div>,
  },
  "payroll.attendance.reviewed": {
    icon:Pencil,iconClass:"text-brand bg-brand/10",
    buildHeadline:e=><>{e.details.status==="ignored"?"исключил(а) выход из расчёта":"подтвердил(а) выход"} · {String(e.details.employee_name??"Сотрудник")}</>,
    buildDetails:e=><div className="text-xs text-muted-foreground"><p>{formatDate(e.details.business_date)} · отметка прихода</p><p>{String(e.details.reason??"")}</p></div>,
  },
  "payroll.attendance.checked_in": {
    icon:CheckCheck,iconClass:"bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
    buildHeadline:e=><>{checkInPhrase(e.details,!!e.actor).text}</>,
    buildDetails:e=>{const {lines}=checkInPhrase(e.details,!!e.actor);return lines.length?<p className="text-xs text-muted-foreground">{lines.join(" · ")}</p>:null;},
  },
  "payroll.missing_shift.reviewed": {
    icon:Pencil,iconClass:"text-brand bg-brand/10",
    buildHeadline:e=><>подтвердил(а) невыход · {String(e.details.employee_name??"Сотрудник")}</>,
    buildDetails:e=><div className="text-xs text-muted-foreground"><p>{formatDate(e.details.business_date)} · смена по графику без отметки</p><p>{String(e.details.reason??"")}</p></div>,
  },
  "payroll.schedule_attendance.reviewed": {
    icon:Pencil,iconClass:"text-brand bg-brand/10",
    buildHeadline:e=>{const after=e.details.after as Record<string,unknown>|undefined;return <>{after?.decision==="exclude"?"не засчитал(а) смену":"засчитал(а) смену по графику"}</>;},
    buildDetails:e=>{const after=e.details.after as Record<string,unknown>|undefined;return <div className="text-xs text-muted-foreground"><p>{formatDate(after?.business_date)}</p><p>{String(after?.reason??"")}</p></div>;},
  },
  "payroll.position.assigned": {
    icon:Pencil,iconClass:"text-brand bg-brand/10",
    buildHeadline:e=><>назначил(а) должность «{String(e.details.role_name)}» · {String(e.details.employee_name)}</>,
    buildDetails:e=><p className="text-xs text-muted-foreground">Действует с {formatDate(e.details.valid_from)}</p>,
  },
  "payroll.rule.created": {
    icon: Pencil, iconClass:"text-brand bg-brand/10",
    buildHeadline:e=><>сохранил(а) условия оплаты · <Link className="font-medium hover:underline" href={`/people/roles/${String(e.details.role_id)}?tab=compensation`}>{String(e.details.role_name??"Должность")}</Link></>,
    buildDetails:e=><div className="text-xs text-muted-foreground"><p>Действует с {formatDate(e.details.valid_from)}</p><p>{String((e.details.after as Record<string,unknown>|undefined)?.change_reason??"")}</p></div>,
  },
  "payroll.transfer.created": payrollTransferSpec("оформил(а)"),
  "payroll.automation_person.created": {
    icon: FilePlus2, iconClass: "text-brand bg-brand/10",
    buildHeadline:e=><>сохранил(а) сведения для автоматизаций · {String(e.details.employee_name??"Сотрудник")}</>,
    buildDetails:e=><ChangeLines details={e.details}/>,
  },
  "payroll.automation_person.updated": {
    icon: Pencil, iconClass: "text-brand bg-brand/10",
    buildHeadline:e=><>проверил(а) сведения для автоматизаций · {String(e.details.employee_name??"Сотрудник")}</>,
    buildDetails:e=><><ChangeLines details={e.details}/>{!!e.details.reason&&<p className="text-xs text-muted-foreground">{String(e.details.reason)}</p>}</>,
  },
  "payroll.uniform.created": {
    icon: FilePlus2, iconClass: "text-brand bg-brand/10",
    buildHeadline:e=><>добавил(а) покупку формы · {String(e.details.title)}</>,
    buildDetails:e=><p className="text-xs text-muted-foreground">{String(e.details.employee_name??"")} · График возмещения сохранён</p>,
  },
  "payroll.uniform.expense_linked": {
    icon:FilePlus2,iconClass:"text-brand bg-brand/10",
    buildHeadline:e=><>записал(а) расход на форму · {String(e.details.employee_name)}</>,
    buildDetails:e=><p className="text-xs text-muted-foreground">{String(e.details.title)} · {formatAmount(e.details.amount ?? 0)}</p>,
  },
  "payroll.uniform.cancelled": {
    icon: Trash2, iconClass: "text-muted-foreground bg-muted",
    buildHeadline:e=><>отменил(а) будущие удержания за форму · {String(e.details.title)}</>,
    buildDetails:e=><p className="text-xs text-muted-foreground">{String(e.details.employee_name??"")} · {String(e.details.reason)}</p>,
  },
  "payroll.execution.updated": {
    icon:Settings2, iconClass:"text-brand bg-brand/10",
    buildHeadline:()=> <>изменил(а) режим автоматизаций Sheerly</>,
    buildDetails:e=><p className="text-xs text-muted-foreground">Медкнижки и форма: {e.details.salary_from?`с ${formatDate(e.details.salary_from)}`:"сравнение"} · Бонусы: {e.details.bonus_from?`с ${formatDate(e.details.bonus_from)}`:"сравнение"}</p>,
  },
  "payroll.bonus_operation.updated": {
    icon:CreditCard,iconClass:"text-brand bg-brand/10",
    buildHeadline:e=><>обновил(а) бонусную операцию · {String(e.details.employee_name??"Сотрудник")}</>,
    buildDetails:e=><p className="text-xs text-muted-foreground">{Number(e.details.amount??0).toLocaleString("ru-RU")} б. · {({pending:"В очереди",reading:"Проверка баланса",sending:"Отправлена в Quick Resto",done:"Проведена",review:"Нужна сверка",cancelled:"Отменена",money:"Удержано деньгами"} as Record<string,string>)[String(e.details.state)]??"Нужна сверка"}{e.details.message?` · ${String(e.details.message)}`:""}</p>,
  },
  "payroll.bonus_operation.reviewed": {
    icon:CreditCard,iconClass:"text-brand bg-brand/10",
    buildHeadline:e=><>проверил(а) бонусную операцию · {String(e.details.employee_name??"Сотрудник")}</>,
    buildDetails:e=><p className="text-xs text-muted-foreground">{e.details.executed?"Проведение подтверждено":"Подтверждено отсутствие операции, разрешена новая попытка"} · {String(e.details.evidence??"")}</p>,
  },
  "payroll.automation_run.created": {
    icon: Settings2, iconClass: "text-brand bg-brand/10",
    buildHeadline:e=><>{e.details.mode==="native"?"учёл(ла) денежные записи автоматизаций":"сравнил(а) расчёт автоматизаций"}</>,
    buildDetails:e=><p className="text-xs text-muted-foreground">{formatDate(e.details.date)} · Учтено: {Number(e.details.applied??0)} · На проверке: {Number(e.details.blockers??0)}</p>,
  },
  "payroll.automation_settings.updated": {
    icon: Settings2, iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>изменил(а) настройки медкнижек, формы и мотивации</>,
    buildDetails: (e) => <p className="text-xs text-muted-foreground">Версия {String(e.details.version)} · <Link className="text-brand hover:underline" href={`/org/venues/${e.entity_id}/payroll`}>Настройки и история</Link></p>,
  },
  "payroll.transfer.cancelled": payrollTransferSpec("отменил(а)"),
  "payroll.transfer.updated": payrollTransferSpec("изменил(а)"),
  "payroll.adjustment.created": payrollAdjustmentSpec("добавил(а)", FilePlus2),
  "payroll.adjustment.updated": payrollAdjustmentSpec("изменил(а)", Pencil),
  "payroll.adjustment.deleted": payrollAdjustmentSpec("удалил(а)", Trash2),
  "payroll.adjustment.restored": payrollAdjustmentSpec("восстановил(а)", RotateCcw),
  "payroll.adjustment.commented": payrollAdjustmentSpec("прокомментировал(а)", FileEdit),
  "payroll.adjustment.comment_reviewed": payrollAdjustmentSpec("рассмотрел(а) комментарий", CheckCircle2),
  "payroll.adjustment.photo_added": payrollAdjustmentSpec("добавил(а) фото", FilePlus2),
  ...candidateAuditSpecs,
  "candidate.archived": {icon:Archive,iconClass:"text-muted-foreground bg-muted",buildHeadline:e=><>архивировал(а) анкету кандидата «{String(e.details.name??"")}»</>},
  "candidate.restored": {icon:RotateCcw,iconClass:"text-brand bg-brand/10",buildHeadline:e=><>восстановил(а) анкету кандидата «{String(e.details.name??"")}»</>},
  "candidate.deleted": {icon:Trash2,iconClass:"text-destructive bg-destructive/10",buildHeadline:e=><>удалил(а) анкету кандидата «{String(e.details.name??"")}»</>},
  // ── staff ──────────────────────────────────────────────────
  "staff.hired": {
    icon: UserPlus,
    iconClass: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
    buildHeadline: (e) => {
      const role = (e.details.role_name as string) || "";
      return role ? (
        <>
          принял(а) на работу <StaffName event={e} /> на должность{" "}
          <strong className="font-medium">{role}</strong>
        </>
      ) : (
        <>
          принял(а) на работу <StaffName event={e} />
        </>
      );
    },
  },
  "staff.fired": {
    icon: UserMinus,
    iconClass: "text-destructive bg-destructive/10",
    buildHeadline: (e) => {
      const reason = (e.details.reason as string) || "";
      return reason ? (
        <>
          уволил(а) <StaffName event={e} />. Причина:{" "}
          <span className="text-muted-foreground">{reason}</span>
        </>
      ) : (
        <>
          уволил(а) <StaffName event={e} />
        </>
      );
    },
  },
  "staff.chats.removed": {
    icon: Send,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) =>
      // С названием — убрали из одного чата, без него — из всех.
      e.details.chat ? (
        <>
          убрал(а) из чата Telegram «{String(e.details.chat)}»: <StaffName event={e} />
          {e.details.still_banned === true ? " (блокировку в Telegram снять не удалось)" : null}
        </>
      ) : (
        <>
          убрал(а) из чатов Telegram: <StaffName event={e} />
        </>
      ),
  },
  "staff.chats.hidden": {
    icon: Send,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => (
      <>
        {/* С названием — скрыт один чат, без него — человек целиком. */}
        {e.details.chat
          ? `скрыл(а) расхождение по чату Telegram «${String(e.details.chat)}»: `
          : "перестал(а) следить за чатами Telegram: "}
        <ChatPersonName event={e} />
      </>
    ),
  },
  "staff.chats.shown": {
    icon: Send,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => (
      <>
        {e.details.chat
          ? `снова следит за чатом Telegram «${String(e.details.chat)}»: `
          : "снова следит за чатами Telegram: "}
        <ChatPersonName event={e} />
      </>
    ),
  },
  "staff.telegram.connected": {
    icon: Send,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) =>
      e.details.before && e.details.before !== e.details.after ? <>сменил(а) свой Telegram</> : <>подключил(а) свой Telegram</>,
    buildDetails: (e) => (
      <p className="text-xs text-muted-foreground">
        Telegram ID {String(e.details.after ?? "")}
        {e.details.before && e.details.before !== e.details.after ? `, прежний ${String(e.details.before)}` : ""}
      </p>
    ),
  },
  "staff.extra_phones.updated": {
    icon: Send,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => (
      <>
        изменил(а) дополнительные номера: <StaffName event={e} />
      </>
    ),
  },
  "staff.chat_invites.sent": {
    icon: Send,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => {
      const revoked = Number(e.details.revoked ?? 0);
      return (
        <>
          {/* С названием — пригласили в один чат, без него — во все чаты должности. */}
          {e.details.chat
            ? `отправил(а) приглашение в чат Telegram «${String(e.details.chat)}»: `
            : "отправил(а) новые приглашения в чаты Telegram: "}
          <StaffName event={e} />
          {revoked > 0 && (
            <span className="text-muted-foreground">
              {" "}
              (старые ссылки отозваны: {revoked})
            </span>
          )}
        </>
      );
    },
  },
  "staff.chat_invites.not_revoked": {
    icon: Send,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => (
      <>
        не удалось отменить ссылки-приглашения в Telegram ({Number(e.details.count ?? 0)}), возможно, по ним
        ещё можно войти:{" "}
        {e.details.employee_name ? <>подменный · {String(e.details.employee_name)}</> : <StaffName event={e} />}
      </>
    ),
  },
  "staff.celebration.sent": {
    icon: Send,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => (
      <>
        поздравление в рабочем чате Telegram
        {e.details.unconfirmed === true ? " (отправка не подтверждена)" : null}: <StaffName event={e} />
      </>
    ),
  },
  "staff.medbook_reminder.sent": {
    icon: Send,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => (
      <>
        напомнил(а) в чате Telegram о медкнижке: <StaffName event={e} />
      </>
    ),
  },
  "staff.access_removed": {
    icon: UserMinus,
    iconClass: "text-destructive bg-destructive/10",
    buildHeadline: (e) => <>подтвердил(а) закрытие внешнего доступа <StaffName event={e} /></>,
  },
  "staff.restored": {
    icon: RotateCcw,
    iconClass: "text-foreground bg-muted",
    buildHeadline: (e) => {
      const prevReason = (e.details.previous_reason as string) || "";
      const prevAt = formatDate(e.details.previous_fired_at);
      return prevReason ? (
        <>
          восстановил(а) <StaffName event={e} /> (ранее уволен {prevAt}:{" "}
          <span className="text-muted-foreground">{prevReason}</span>)
        </>
      ) : (
        <>
          восстановил(а) <StaffName event={e} />
        </>
      );
    },
  },
  "staff.role_changed": {
    icon: ArrowLeftRight,
    iconClass: "bg-violet-500/10 text-violet-700 dark:text-violet-400",
    buildHeadline: (e) => {
      const oldRole = (e.details.old_role_name as string) || "—";
      const newRole = (e.details.new_role_name as string) || "—";
      return (
        <>
          перевёл(а) <StaffName event={e} />:{" "}
          <span className="line-through text-muted-foreground">{oldRole}</span>
          {" → "}
          <strong className="font-medium">{newRole}</strong>
        </>
      );
    },
  },
  "staff.profile_updated": {
    icon: IdCard,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => (
      <>
        обновил(а) контакты у <StaffName event={e} />
      </>
    ),
    buildDetails: (e) => <ChangeLines details={e.details} />,
  },
  "staff.account_details_updated": {
    icon: IdCard,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => (
      <>
        обновил(а) HR-данные у <StaffName event={e} />
      </>
    ),
    buildDetails: (e) => <ChangeLines details={e.details} />,
  },

  // ── invitation ─────────────────────────────────────────────
  "invitation.sent": {
    icon: Mail,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => {
      const role = (e.details.role_name as string) || "";
      return role ? (
        <>
          отправил(а) приглашение <InvitationEmail event={e} /> на должность{" "}
          <strong className="font-medium">{role}</strong>
        </>
      ) : (
        <>
          отправил(а) приглашение <InvitationEmail event={e} />
        </>
      );
    },
  },
  "invitation.accepted": {
    icon: MailCheck,
    iconClass: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
    buildHeadline: (e) => (
      <>
        принял(а) приглашение (<InvitationEmail event={e} />)
      </>
    ),
  },
  "invitation.cancelled": {
    icon: MailX,
    iconClass: "text-muted-foreground bg-muted",
    buildHeadline: (e) => (
      <>
        отменил(а) приглашение <InvitationEmail event={e} />
      </>
    ),
  },

  // ── role ───────────────────────────────────────────────────
  "role.created": {
    icon: ShieldPlus,
    iconClass: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
    buildHeadline: (e) => (
      <>
        создал(а) должность <RoleName event={e} />
      </>
    ),
  },
  "role.department_changed": {
    icon: FileEdit,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => (
      <>изменил(а) подразделение должности <RoleName event={e} /></>
    ),
    buildDetails: (e) => (
      <p className="text-xs text-muted-foreground">
        {String(e.details.old_department_name || "Без подразделения")}
        {" → "}
        {String(e.details.new_department_name || "Без подразделения")}
      </p>
    ),
  },
  "role.medical_book_changed": {
    icon: FileEdit,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => (
      <>
        {e.details.required ? "включил(а)" : "выключил(а)"} требование
        медкнижки у должности <RoleName event={e} />
      </>
    ),
  },
  "role.checkin_changed": {
    icon: FileEdit,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => (
      <>
        {e.details.marks ? "включил(а)" : "выключил(а)"} отметку прихода у должности{" "}
        <RoleName event={e} />
      </>
    ),
  },
  "role.renamed": {
    icon: FileEdit,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => {
      const oldName = (e.details.old_name as string) || "";
      const newName = (e.details.new_name as string) || "";
      return (
        <>
          переименовал(а) должность:{" "}
          <span className="text-muted-foreground line-through">«{oldName}»</span>
          {" → "}
          <strong className="font-medium">«{newName}»</strong>
        </>
      );
    },
  },
  "role.deleted": {
    icon: ShieldX,
    iconClass: "text-destructive bg-destructive/10",
    buildHeadline: (e) => (
      <>
        удалил(а) должность <RoleName event={e} />
      </>
    ),
  },
  "role.template_applied": {
    icon: Key,
    iconClass: "bg-amber-500/10 text-amber-700 dark:text-amber-400",
    buildHeadline: (e) => (
      <>
        применил(а) шаблон прав{" "}
        <strong className="font-medium">«{(e.details.template as string) || "—"}»</strong> к должности{" "}
        <RoleName event={e} />
      </>
    ),
  },
  "role.permissions_changed": {
    icon: Key,
    iconClass: "bg-amber-500/10 text-amber-700 dark:text-amber-400",
    buildHeadline: (e) => {
      const desc =
        (e.details.permission_description as string) ||
        (e.details.permission_code as string) ||
        "право";
      const action = e.details.action as string | undefined;
      let verbPhrase: ReactNode;
      if (action === "granted") {
        verbPhrase = (
          <>
            выдал(а) право <strong className="font-medium">«{desc}»</strong>
          </>
        );
      } else if (action === "revoked") {
        verbPhrase = (
          <>
            отозвал(а) право <strong className="font-medium">«{desc}»</strong>
          </>
        );
      } else {
        verbPhrase = (
          <>
            сбросил(а) право <strong className="font-medium">«{desc}»</strong> к
            дефолту
          </>
        );
      }
      return (
        <>
          {verbPhrase} у должности <RoleName event={e} />
        </>
      );
    },
  },

  // ── department ─────────────────────────────────────────────
  "department.created": {
    icon: Boxes,
    iconClass: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
    buildHeadline: (e) => (
      <>
        создал(а) подразделение <DepartmentName event={e} />
      </>
    ),
  },
  "department.renamed": {
    icon: FileEdit,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => {
      const oldName = (e.details.old_name as string) || "";
      const newName = (e.details.new_name as string) || "";
      return (
        <>
          переименовал(а) подразделение:{" "}
          <span className="text-muted-foreground line-through">«{oldName}»</span>
          {" → "}
          <strong className="font-medium">«{newName}»</strong>
        </>
      );
    },
  },
  "department.head_changed": {
    icon: Crown,
    iconClass: "bg-amber-500/10 text-amber-700 dark:text-amber-400",
    buildHeadline: (e) => {
      const had = Boolean(e.details.old_head_role_id);
      const has = Boolean(e.details.new_head_role_id);
      let verb: ReactNode;
      if (!had && has) verb = <>назначил(а) руководящую должность</>;
      else if (had && !has) verb = <>снял(а) руководящую должность</>;
      else verb = <>сменил(а) руководящую должность</>;
      return (
        <>
          {verb} в <DepartmentName event={e} />
        </>
      );
    },
  },
  "department.deleted": {
    icon: Trash2,
    iconClass: "text-destructive bg-destructive/10",
    buildHeadline: (e) => (
      <>
        удалил(а) подразделение <DepartmentName event={e} />
      </>
    ),
  },

  // ── finance.transaction ────────────────────────────────────
  "finance.transaction.created": {
    icon: CircleArrowUp,
    iconClass: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
    buildHeadline: (e) => {
      const txType = e.details.type as string | undefined;
      const amount = formatAmount(e.details.amount, (e.details.currency as string) || "RUB");
      const cat = e.details.category_name as string | undefined;
      const cp = e.details.counterparty_name as string | undefined;
      return (
        <>
          добавил(а) {txTypeLabel(txType)} <TxRef event={e} /> на{" "}
          <strong className="font-medium">{amount}</strong>
          {cat && (
            <>
              {" "}— <span className="text-muted-foreground">{cat}</span>
            </>
          )}
          {cp && (
            <>
              {" "}/ <span className="text-muted-foreground">{cp}</span>
            </>
          )}
        </>
      );
    },
  },
  "finance.transaction.updated": {
    icon: Pencil,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => (
      <>
        изменил(а) транзакцию <TxRef event={e} />
      </>
    ),
    buildDetails: (e) => <ChangeLines details={e.details} />,
  },
  // Массовая правка: одна строка на команду (миграция 372).
  "finance.transaction.bulk_updated": {
    icon: Pencil,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => {
      const count = Number(e.details.count ?? 0);
      const field = e.details.field as string | undefined;
      const fieldLabel =
        field === "category_id" ? "статью" : field === "counterparty_id" ? "контрагента" : "заведение";
      const value = (e.details.value_name as string | null | undefined) ?? null;
      return (
        <>
          сменил(а) {fieldLabel} у {countRu(count, "операции", "операций", "операций")}:{" "}
          <strong className="font-medium">
            {value ?? (field === "category_id" ? "без статьи" : field === "counterparty_id" ? "без контрагента" : "без заведения")}
          </strong>
        </>
      );
    },
    buildDetails: (e) => {
      const ids = Array.isArray(e.details.public_ids) ? (e.details.public_ids as number[]) : [];
      if (ids.length === 0) return null;
      const shown = ids.slice(0, 20).map((n) => `#${n}`).join(", ");
      return (
        <p className="text-xs text-muted-foreground">
          {shown}
          {ids.length > 20 ? ` и ещё ${ids.length - 20}` : ""}
        </p>
      );
    },
  },
  "finance.transaction.deleted": {
    icon: Trash2,
    iconClass: "text-destructive bg-destructive/10",
    buildHeadline: (e) => {
      const amount = formatAmount(e.details.amount);
      return (
        <>
          удалил(а) транзакцию <TxRef event={e} /> на{" "}
          <span className="text-muted-foreground">{amount}</span>
        </>
      );
    },
  },
  "finance.transaction.restored": {
    icon: RotateCcw,
    iconClass: "text-foreground bg-muted",
    buildHeadline: (e) => (
      <>
        восстановил(а) транзакцию <TxRef event={e} />
      </>
    ),
  },

  // ── finance.bank_account ───────────────────────────────────
  "finance.bank_account.created": {
    icon: CreditCard,
    iconClass: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
    buildHeadline: (e) => (
      <>
        создал(а) счёт{" "}
        <strong className="font-medium">«{bankAccountName(e)}»</strong>
      </>
    ),
  },
  "finance.bank_account.updated": {
    icon: Pencil,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => (
      <>
        изменил(а) счёт{" "}
        <strong className="font-medium">«{bankAccountName(e)}»</strong>
      </>
    ),
    buildDetails: (e) => <ChangeLines details={e.details} />,
  },
  "finance.bank_account.archived": {
    icon: Archive,
    iconClass: "text-muted-foreground bg-muted",
    buildHeadline: (e) => (
      <>
        архивировал(а) счёт{" "}
        <strong className="font-medium">«{bankAccountName(e)}»</strong>
      </>
    ),
  },
  "finance.bank_account.restored": {
    icon: RotateCcw,
    iconClass: "text-foreground bg-muted",
    buildHeadline: (e) => (
      <>
        восстановил(а) счёт{" "}
        <strong className="font-medium">«{bankAccountName(e)}»</strong>
      </>
    ),
  },

  // ── finance.bank_account_group ─────────────────────────────
  // Одна запись на сохранение панели «Группы счетов».
  "finance.bank_account_group.changed": {
    icon: Layers,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: () => <>изменил(а) группы счетов</>,
    buildDetails: (e) => <BankAccountGroupLines details={e.details} />,
  },

  // ── finance.category ───────────────────────────────────────
  "finance.category.created": {
    icon: Tag,
    iconClass: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
    buildHeadline: (e) => {
      const t = e.details.type as string | undefined;
      const typeLabel = t === "income" ? "доходов" : t === "expense" ? "расходов" : "";
      return (
        <>
          создал(а) статью {typeLabel && <span className="text-muted-foreground">{typeLabel} </span>}
          <strong className="font-medium">«{categoryName(e)}»</strong>
        </>
      );
    },
  },
  "finance.category.updated": {
    icon: Pencil,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => (
      <>
        изменил(а) статью{" "}
        <strong className="font-medium">«{categoryName(e)}»</strong>
      </>
    ),
    buildDetails: (e) => <ChangeLines details={e.details} />,
  },
  "finance.category.archived": {
    icon: Archive,
    iconClass: "text-muted-foreground bg-muted",
    buildHeadline: (e) => (
      <>
        архивировал(а) статью{" "}
        <strong className="font-medium">«{categoryName(e)}»</strong>
      </>
    ),
  },
  "finance.category.restored": {
    icon: RotateCcw,
    iconClass: "text-foreground bg-muted",
    buildHeadline: (e) => (
      <>
        восстановил(а) статью{" "}
        <strong className="font-medium">«{categoryName(e)}»</strong>
      </>
    ),
  },

  // ── finance.counterparty ───────────────────────────────────
  "finance.counterparty.created": {
    icon: Building2,
    iconClass: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
    buildHeadline: (e) => {
      const inn = e.details.inn as string | undefined;
      return (
        <>
          добавил(а) контрагента{" "}
          <strong className="font-medium">«{counterpartyName(e)}»</strong>
          {inn && <span className="text-muted-foreground"> (ИНН {inn})</span>}
        </>
      );
    },
  },
  "finance.counterparty.updated": {
    icon: Pencil,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => (
      <>
        изменил(а) контрагента{" "}
        <strong className="font-medium">«{counterpartyName(e)}»</strong>
      </>
    ),
    buildDetails: (e) => <ChangeLines details={e.details} />,
  },
  "finance.counterparty.archived": {
    icon: Archive,
    iconClass: "text-muted-foreground bg-muted",
    buildHeadline: (e) => (
      <>
        архивировал(а) контрагента{" "}
        <strong className="font-medium">«{counterpartyName(e)}»</strong>
      </>
    ),
  },
  // ── finance.posting_rule ───────────────────────────────────
  "finance.posting_rule.created": {
    icon: FilePlus2,
    iconClass: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
    buildHeadline: (e) => <>добавил(а) правило разнесения{postingRuleTitle(e)}</>,
    buildDetails: (e) => postingRulePhrase(e),
  },
  "finance.posting_rule.updated": {
    icon: Pencil,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => {
      const enabled = e.details.enabled;
      if (enabled === true) return <>включил(а) правило разнесения{postingRuleTitle(e)}</>;
      if (enabled === false) return <>выключил(а) правило разнесения{postingRuleTitle(e)}</>;
      return <>изменил(а) правило разнесения{postingRuleTitle(e)}</>;
    },
    buildDetails: (e) => postingRulePhrase(e),
  },
  "finance.posting_rule.deleted": {
    icon: Trash2,
    iconClass: "text-destructive bg-destructive/10",
    buildHeadline: (e) => <>удалил(а) правило разнесения{postingRuleTitle(e)}</>,
    buildDetails: (e) => postingRulePhrase(e),
  },
  "finance.posting_rule.order_changed": {
    icon: Layers,
    iconClass: "text-foreground bg-muted",
    buildHeadline: () => <>изменил(а) порядок правил разнесения</>,
  },
  "finance.counterparty.restored": {
    icon: RotateCcw,
    iconClass: "text-foreground bg-muted",
    buildHeadline: (e) => (
      <>
        восстановил(а) контрагента{" "}
        <strong className="font-medium">«{counterpartyName(e)}»</strong>
      </>
    ),
  },

  // ── venues ─────────────────────────────────────────────────
  "venue.created": {
    icon: Store,
    iconClass: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
    buildHeadline: (e) => (
      <>
        создал(а) заведение{" "}
        <strong className="font-medium">«{venueName(e)}»</strong>
      </>
    ),
  },
  "venue.updated": {
    icon: Pencil,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => (
      <>
        изменил(а) заведение{" "}
        <strong className="font-medium">«{venueName(e)}»</strong>
      </>
    ),
    buildDetails: (e) => <ChangeLines details={e.details} />,
  },
  "venue.deleted": {
    icon: Trash2,
    iconClass: "text-destructive bg-destructive/10",
    buildHeadline: (e) => (
      <>
        удалил(а) заведение{" "}
        <strong className="font-medium">«{venueName(e)}»</strong>
      </>
    ),
  },

  // ── legal_entities ─────────────────────────────────────────
  "legal_entity.created": {
    icon: Landmark,
    iconClass: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
    buildHeadline: (e) => {
      const inn = e.details.inn as string | undefined;
      return (
        <>
          добавил(а) юрлицо{" "}
          <strong className="font-medium">«{legalEntityName(e)}»</strong>
          {inn && <span className="text-muted-foreground"> (ИНН {inn})</span>}
        </>
      );
    },
  },
  "legal_entity.updated": {
    icon: Pencil,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => (
      <>
        изменил(а) юрлицо{" "}
        <strong className="font-medium">«{legalEntityName(e)}»</strong>
      </>
    ),
    buildDetails: (e) => <ChangeLines details={e.details} />,
  },
  "legal_entity.archived": {
    icon: Archive,
    iconClass: "text-muted-foreground bg-muted",
    buildHeadline: (e) => (
      <>
        архивировал(а) юрлицо{" "}
        <strong className="font-medium">«{legalEntityName(e)}»</strong>
      </>
    ),
  },
  "legal_entity.restored": {
    icon: RotateCcw,
    iconClass: "text-foreground bg-muted",
    buildHeadline: (e) => (
      <>
        восстановил(а) юрлицо{" "}
        <strong className="font-medium">«{legalEntityName(e)}»</strong>
      </>
    ),
  },
  "legal_entity.deleted": {
    icon: Trash2,
    iconClass: "text-destructive bg-destructive/10",
    buildHeadline: (e) => (
      <>
        удалил(а) юрлицо{" "}
        <strong className="font-medium">«{legalEntityName(e)}»</strong>
      </>
    ),
  },

  // ── accounts ───────────────────────────────────────────────
  "account.updated": {
    icon: Settings2,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => (
      <>
        изменил(а) настройки аккаунта{" "}
        <strong className="font-medium">«{accountName(e)}»</strong>
      </>
    ),
    buildDetails: (e) => <ChangeLines details={e.details} />,
  },

  // ── kb_page ─────────────────────────────────────────────────
  // Единственное место рендера KB-событий: общий журнал /org/audit (фильтр
  // раздела «База знаний») и «Последние изменения» в «Обзоре» базы знаний —
  // оба через AuditEventRow.
  "kb_page.created": {
    icon: FilePlus2,
    iconClass: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
    buildHeadline: (e) => (
      <>
        создал(а) страницу{" "}
        <KbPageTitle event={e} text={e.details.title as string} />
      </>
    ),
  },
  "kb_page.edited": {
    icon: Pencil,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => (
      <>
        изменил(а) страницу{" "}
        <KbPageTitle event={e} text={e.details.title as string} />
      </>
    ),
  },
  "kb_page.renamed": {
    icon: FileEdit,
    iconClass: "text-brand bg-brand/10",
    buildHeadline: (e) => (
      <>
        переименовал(а):{" "}
        <span className="text-muted-foreground line-through">
          {(e.details.old_title as string) || "Без названия"}
        </span>
        {" → "}
        <KbPageTitle event={e} text={e.details.new_title as string} />
      </>
    ),
  },
  "kb_page.moved": {
    icon: ArrowRightFromLine,
    iconClass: "bg-violet-500/10 text-violet-700 dark:text-violet-400",
    buildHeadline: (e) => (
      <>
        переместил(а) страницу{" "}
        <KbPageTitle event={e} text={e.details.title as string} />
      </>
    ),
  },
  "kb_page.deleted": {
    icon: Trash2,
    iconClass: "text-destructive bg-destructive/10",
    buildHeadline: (e) => (
      <>
        удалил(а) страницу{" "}
        <KbPageTitle event={e} text={e.details.title as string} />
      </>
    ),
  },
  "kb_page.restored": {
    icon: RotateCcw,
    iconClass: "text-foreground bg-muted",
    buildHeadline: (e) => (
      <>
        восстановил(а) страницу{" "}
        <KbPageTitle event={e} text={e.details.title as string} />{" "}
        из корзины
      </>
    ),
  },
  "kb_page.locked": {
    icon: Lock,
    iconClass: "bg-amber-500/10 text-amber-700 dark:text-amber-400",
    buildHeadline: (e) => (
      <>
        закрыл(а) страницу{" "}
        <KbPageTitle event={e} text={e.details.title as string} />{" "}
        от редактирования
      </>
    ),
  },
  "kb_page.unlocked": {
    icon: LockOpen,
    iconClass: "text-foreground bg-muted",
    buildHeadline: (e) => (
      <>
        снял(а) защиту от редактирования со страницы{" "}
        <KbPageTitle event={e} text={e.details.title as string} />
      </>
    ),
  },
  "kb_page.reread_requested": {
    icon: RotateCcw,
    iconClass: "bg-amber-500/10 text-amber-700 dark:text-amber-400",
    buildHeadline: (e) => (
      <>
        попросил(а) перечитать страницу{" "}
        <strong className="font-medium">
          «{(e.details.title as string) || "Без названия"}»
        </strong>
        {typeof e.details.notified === "number" && e.details.notified > 0
          ? ` (${countRu(e.details.notified, "человек", "человека", "человек")})`
          : ""}
      </>
    ),
  },
  "kb_page.reminder_sent": {
    icon: BellRing,
    iconClass: "bg-brand/10 text-brand",
    buildHeadline: (e) => (
      <>
        напомнил(а) прочитать страницу{" "}
        <strong className="font-medium">
          «{(e.details.title as string) || "Без названия"}»
        </strong>
        {typeof e.details.notified === "number"
          ? ` (${countRu(e.details.notified, "человек", "человека", "человек")})`
          : ""}
      </>
    ),
  },
  "kb_page.reread_dismissed": {
    icon: CheckCheck,
    iconClass: "bg-muted text-muted-foreground",
    buildHeadline: (e) => (
      <>
        отметил(а), что после правки перечитывать не нужно, страницу{" "}
        <strong className="font-medium">
          «{(e.details.title as string) || "Без названия"}»
        </strong>
      </>
    ),
  },
  "kb_page.required_reading_toggled": {
    icon: BookOpen,
    iconClass: "bg-amber-500/10 text-amber-700 dark:text-amber-400",
    buildHeadline: (e) => {
      const newValue = Boolean(
        (e.details as { new_value?: boolean; enabled?: boolean }).new_value ??
          (e.details as { enabled?: boolean }).enabled,
      );
      return (
        <>
          {newValue
            ? "пометил(а) как обязательную к прочтению страницу"
            : "снял(а) флаг обязательного прочтения со страницы"}{" "}
          <strong className="font-medium">
            «{(e.details.title as string) || "Без названия"}»
          </strong>
        </>
      );
    },
  },
};

// ── inventory.* ───────────────────────────────────────────────────
// Audit-коды событий акта инвентаризации = `inventory.<eventType>` (см.
// writeInventoryResultEvent в inventory/actions-shared.ts). Раньше их не было
// в SPECS → в общем журнале /org/audit показывался сырой код. Метки
// согласованы с вкладкой «Журнал» карточки акта. Сущность
// inventory_document в AuditEntitySnapshot не резолвится, поэтому фраза без
// ссылки — просто человекочитаемое действие.
const INVENTORY_EVENT_SPECS: Array<[string, string, LucideIcon, string]> = [
  ["draft_started", "начал(а) заполнение акта инвентаризации", FileEdit, "text-brand bg-brand/10"],
  ["submitted", "завершил(а) акт инвентаризации", CircleArrowUp, "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"],
  ["assignee_changed", "сменил(а) исполнителя акта инвентаризации", UserPlus, "text-brand bg-brand/10"],
  ["reviewer_changed", "сменил(а) проверяющего акта инвентаризации", IdCard, "text-brand bg-brand/10"],
  ["recount_marked", "отметил(а) позицию акта на пересчёт", RotateCcw, "bg-amber-500/10 text-amber-700 dark:text-amber-400"],
  ["recount_unmarked", "снял(а) отметку пересчёта в акте", RotateCcw, "text-muted-foreground bg-muted"],
  ["returned_for_recount", "вернул(а) акт инвентаризации на пересчёт", RotateCcw, "bg-amber-500/10 text-amber-700 dark:text-amber-400"],
  ["resort_created", "создал(а) пересорт в акте инвентаризации", ArrowLeftRight, "bg-violet-500/10 text-violet-700 dark:text-violet-400"],
  ["resort_voided", "отменил(а) пересорт в акте инвентаризации", RotateCcw, "text-muted-foreground bg-muted"],
  ["suggestion_applied", "применил(а) подсказку пересорта", ArrowLeftRight, "bg-violet-500/10 text-violet-700 dark:text-violet-400"],
  ["suggestion_dismissed", "скрыл(а) подсказку пересорта", Activity, "text-muted-foreground bg-muted"],
  ["results_finalized", "подвёл(а) итоги акта инвентаризации", Lock, "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"],
  ["results_reopened", "переоткрыл(а) итоги акта инвентаризации", LockOpen, "bg-amber-500/10 text-amber-700 dark:text-amber-400"],
  ["results_refreshed", "обновил(а) итоги акта инвентаризации", RotateCcw, "text-brand bg-brand/10"],
  ["comment_updated", "оставил(а) комментарий к позиции акта", Pencil, "text-brand bg-brand/10"],
  ["exclude_enabled", "исключил(а) позицию из итогов акта", Archive, "bg-amber-500/10 text-amber-700 dark:text-amber-400"],
  ["exclude_disabled", "вернул(а) позицию в итог акта", RotateCcw, "text-muted-foreground bg-muted"],
  ["persistent_exclusion_enabled", "добавил(а) автоисключение позиции", ShieldX, "bg-amber-500/10 text-amber-700 dark:text-amber-400"],
  ["persistent_exclusion_disabled", "убрал(а) автоисключение позиции", ShieldPlus, "text-muted-foreground bg-muted"],
  ["resort_recalculated", "пересчитал(а) пересорт в акте инвентаризации", ArrowLeftRight, "bg-violet-500/10 text-violet-700 dark:text-violet-400"],
  ["results_recheck_drift", "заметил(а) изменения в Quick Resto по акту инвентаризации", Activity, "bg-amber-500/10 text-amber-700 dark:text-amber-400"],
  ["recount_split", "вынес(ла) позиции на пересчёт в отдельный акт из акта", Split, "bg-amber-500/10 text-amber-700 dark:text-amber-400"],
  ["qr_unprocessed", "обнаружил(а) при синхронизации, что в Quick Resto распровели акт", ArrowDownToLine, "bg-amber-500/10 text-amber-700 dark:text-amber-400"],
  ["description_updated", "изменил(а) описание ингредиента", Pencil, "text-brand bg-brand/10"],
  ["supplier_added", "добавил(а) поставщика ингредиента", FilePlus2, "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"],
  ["supplier_updated", "изменил(а) поставщика ингредиента", Pencil, "text-brand bg-brand/10"],
  ["supplier_removed", "удалил(а) поставщика ингредиента", Trash2, "text-destructive bg-destructive/10"],
];

/** Подпись автоматической фиксации итогов: взвешивание или загрузка проведённых актов. */
export function automaticFinalizeTail(details: Record<string, unknown>): string | null {
  const who =
    typeof details.actorName === "string" && details.actorName.trim() ? ` (${details.actorName.trim()})` : "";
  if (details.source === "weighing") return `автоматически по взвешиванию${who}`;
  if (details.source === "import") return `при загрузке проведённых актов${who}`;
  return null;
}

const INVENTORY_SPECS: Record<string, AuditEventSpec> = Object.fromEntries(
  INVENTORY_EVENT_SPECS.map(([type, phrase, icon, iconClass]) => [
    `inventory.${type}`,
    {
      icon,
      iconClass,
      buildHeadline: (e) => (
        <>
          {phrase}
          <InventoryDocumentRef event={e} />
        </>
      ),
      buildDetails: (e) => <InventoryEventDetails event={e} />,
    } satisfies AuditEventSpec,
  ]),
);
{
  const base = INVENTORY_SPECS["inventory.results_finalized"];
  INVENTORY_SPECS["inventory.results_finalized"] = {
    ...base,
    buildHeadline: (e) => {
      const tail = automaticFinalizeTail(e.details);
      if (!tail) return base.buildHeadline(e);
      return (
        <>
          зафиксировал(а) итоги акта
          <InventoryDocumentRef event={e} /> {tail}
        </>
      );
    },
  };
}

/**
 * Подробности события акта: позиции, кого назначили, причина, комментарий.
 * Названия позиций и текст события пишет writeInventoryAudit (с 20.11.2026;
 * более ранние записи дозаполнены миграцией 366). Пусто — ничего не рисуем.
 */
function InventoryEventDetails({ event }: { event: AuditEvent }) {
  const d = event.details;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const names = Array.isArray(d.item_names)
    ? d.item_names.filter((v): v is string => typeof v === "string")
    : [];
  const total = typeof d.item_count === "number" ? d.item_count : names.length;
  const rest = total - names.length;
  const message = str(d.message);
  // «Назначил исполнителя: Имя» — имя после двоеточия; «Снял …» без имени.
  const person =
    event.action_code === "inventory.assignee_changed" ||
    event.action_code === "inventory.reviewer_changed"
      ? message?.includes(":")
        ? message.slice(message.indexOf(":") + 1).trim()
        : message
          ? "снят"
          : null
      : null;
  const lines: Array<[string, string]> = [];
  if (person)
    lines.push([
      event.action_code === "inventory.assignee_changed" ? "Исполнитель" : "Проверяющий",
      person,
    ]);
  if (names.length > 0)
    lines.push([total > 1 ? "Позиции" : "Позиция", names.join(", ") + (rest > 0 ? ` и ещё ${rest}` : "")]);
  else if (typeof d.count === "number" && d.count > 1) lines.push(["Позиций", String(d.count)]);
  const reason = str(d.reason) ?? str(d.note);
  if (reason) lines.push(["Причина", reason]);
  const comment = str(d.comment);
  if (comment) lines.push(["Комментарий", comment]);
  if (lines.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5 text-[13px] text-muted-foreground">
      {lines.map(([label, value]) => (
        <p key={label}>
          {label}: <span className="text-foreground">{value}</span>
        </p>
      ))}
    </div>
  );
}

/** «№ 12 от 5 ноя» — ссылка на акт, если он ещё доступен. */
function InventoryDocumentRef({ event }: { event: AuditEvent }) {
  const entity = event.entity;
  if (event.entity_type !== "inventory_document" || !entity) return null;
  if (entity.type !== "inventory_document") return null;
  const label = [
    docNumber(entity.number),
    entity.date ? `от ${formatDate(entity.date.slice(0, 10))}` : null,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <>
      {" "}
      <Link
        href={`/documents/inventory/${entity.id}`}
        className="font-medium hover:underline"
      >
        {label}
      </Link>
    </>
  );
}

export function describeAuditEvent(event: AuditEvent): {
  icon: LucideIcon;
  iconClass: string;
  headline: ReactNode;
  details: ReactNode | null;
} {
  const spec = SPECS[event.action_code] ?? INVENTORY_SPECS[event.action_code];
  if (!spec) {
    return {
      icon: Activity,
      iconClass: "text-muted-foreground bg-muted",
      headline: (
        <span className="text-muted-foreground">{auditFallbackHeadline(event.action_code)}</span>
      ),
      details: null,
    };
  }
  return {
    icon: spec.icon,
    iconClass: spec.iconClass,
    headline: spec.buildHeadline(event),
    details: spec.buildDetails ? spec.buildDetails(event) : null,
  };
}
