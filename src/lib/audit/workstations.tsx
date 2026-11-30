import {
  Ban,
  CircleCheck,
  CircleX,
  Globe,
  KeyRound,
  LogIn,
  LogOut,
  Monitor,
  MonitorCheck,
  MonitorOff,
  type LucideIcon,
} from "lucide-react";

import type { AuditEventSpec } from "./format";
import {
  WORKSTATION_AUDIT_CODES,
  workstationPhrase,
} from "./workstations-text";

// Рабочие станции заведения в общем журнале. Тексты — в workstations-text.ts.

const INFO = "text-brand bg-brand/10";
const SUCCESS = "text-emerald-700 bg-emerald-500/10 dark:text-emerald-400";
const WARNING = "text-amber-700 bg-amber-500/10 dark:text-amber-400";
const DANGER = "text-destructive bg-destructive/10";
const MUTED = "text-muted-foreground bg-muted";

const LOOK: Record<string, [LucideIcon, string]> = {
  "org.workstation.requested": [Monitor, INFO],
  "org.workstation.approved": [MonitorCheck, SUCCESS],
  "org.workstation.rejected": [CircleX, MUTED],
  "org.workstation.revoked": [MonitorOff, DANGER],
  "org.workstation.blocked": [Ban, DANGER],
  "org.workstation.login": [LogIn, SUCCESS],
  "org.workstation.logout": [LogOut, MUTED],
  "org.workstation.pin_locked": [KeyRound, WARNING],
  "org.workstation.ip_changed": [Globe, WARNING],
  "role.station_only_changed": [CircleCheck, INFO],
};

export const workstationAuditSpecs: Record<string, AuditEventSpec> =
  Object.fromEntries(
    WORKSTATION_AUDIT_CODES.map((code) => {
      const [icon, iconClass] = LOOK[code];
      const spec: AuditEventSpec = {
        icon,
        iconClass,
        buildHeadline: (e) => <>{workstationPhrase(code, e.details).text}</>,
        buildDetails: (e) => {
          const { lines } = workstationPhrase(code, e.details);
          if (lines.length === 0) return null;
          return (
            <div className="space-y-0.5 text-xs text-muted-foreground">
              {lines.map((line, i) => (
                <p key={i}>{line}</p>
              ))}
            </div>
          );
        },
      };
      return [code, spec];
    }),
  );
