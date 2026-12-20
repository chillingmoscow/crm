import Link from "next/link";
import {
  ArrowLeftRight,
  Ban,
  CalendarPlus,
  Car,
  CircleCheck,
  Clock,
  LayoutGrid,
  LayoutPanelTop,
  Pencil,
  Receipt,
  Trash2,
  Undo2,
  UserCheck,
  UserX,
  type LucideIcon,
} from "lucide-react";

import type { AuditEvent } from "@/lib/audit/list";
import type { AuditEventSpec } from "./format";
import {
  CRM_RESERVATION_VERBS,
  CRM_VENUE_HALL_VERBS,
  CRM_VENUE_TABLE_VERBS,
  reservationPhrase,
  venueHallPhrase,
  venueTablePhrase,
} from "./crm-hall-text";

// «Гости» в общем журнале: брони «Зала» и справочник столов заведения.
// Тексты фраз — в crm-hall-text.ts (их проверяет node --test).

const INFO = "text-brand bg-brand/10";
const SUCCESS = "text-emerald-700 bg-emerald-500/10 dark:text-emerald-400";
const DANGER = "text-destructive bg-destructive/10";
const MUTED = "text-muted-foreground bg-muted";

const RESERVATION_LOOK: Record<(typeof CRM_RESERVATION_VERBS)[number], [LucideIcon, string]> = {
  created: [CalendarPlus, INFO],
  updated: [Pencil, INFO],
  seated: [UserCheck, SUCCESS],
  moved: [ArrowLeftRight, INFO],
  extended: [Clock, INFO],
  finished: [CircleCheck, MUTED],
  cancelled: [Ban, DANGER],
  no_show: [UserX, DANGER],
  reverted: [Undo2, MUTED],
  pass_ordered: [Car, SUCCESS],
  pass_cleared: [Car, MUTED],
  deleted: [Trash2, DANGER],
  cash_came: [Receipt, SUCCESS],
  cash_absent: [Receipt, MUTED],
  corrected: [Pencil, INFO],
};

function Lines({ lines }: { lines: string[] }) {
  if (lines.length === 0) return null;
  return (
    <div className="space-y-0.5 text-xs text-muted-foreground">
      {lines.map((line, i) => (
        <p key={i}>{line}</p>
      ))}
    </div>
  );
}

/** « · Игорь Савин» — ссылкой на день брони в «Зале». У посадки без гостя имени нет. */
function GuestRef({ event }: { event: AuditEvent }) {
  const guest = typeof event.details.guest === "string" ? event.details.guest : "";
  const date = typeof event.details.date === "string" ? event.details.date : "";
  if (!guest) return null;
  return (
    <>
      {" · "}
      {date ? (
        <Link className="font-medium hover:underline" href={`/crm/hall?date=${date}`}>
          {guest}
        </Link>
      ) : (
        <span className="font-medium">{guest}</span>
      )}
    </>
  );
}

export const crmHallAuditSpecs: Record<string, AuditEventSpec> = {
  ...Object.fromEntries(
    CRM_RESERVATION_VERBS.map((verb) => {
      const [icon, iconClass] = RESERVATION_LOOK[verb];
      const code = `crm.reservation.${verb}`;
      const spec: AuditEventSpec = {
        icon,
        iconClass,
        buildHeadline: (e) => (
          <>
            {reservationPhrase(code, e.details).text}
            <GuestRef event={e} />
          </>
        ),
        buildDetails: (e) => <Lines lines={reservationPhrase(code, e.details).lines} />,
      };
      return [code, spec];
    }),
  ),
  ...Object.fromEntries(
    CRM_VENUE_TABLE_VERBS.map((verb) => {
      const code = `crm.venue_table.${verb}`;
      const spec: AuditEventSpec = {
        icon: LayoutGrid,
        iconClass: verb === "deleted" ? DANGER : verb === "archived" ? MUTED : INFO,
        buildHeadline: (e) => <>{venueTablePhrase(code, e.details).text}</>,
        buildDetails: (e) => <Lines lines={venueTablePhrase(code, e.details).lines} />,
      };
      return [code, spec];
    }),
  ),
  ...Object.fromEntries(
    CRM_VENUE_HALL_VERBS.map((verb) => {
      const code = `crm.venue_hall.${verb}`;
      const spec: AuditEventSpec = {
        icon: LayoutPanelTop,
        iconClass: verb === "deleted" ? DANGER : INFO,
        buildHeadline: (e) => <>{venueHallPhrase(code, e.details).text}</>,
        buildDetails: (e) => <Lines lines={venueHallPhrase(code, e.details).lines} />,
      };
      return [code, spec];
    }),
  ),
};
