import {
  BadgeCheck,
  Ban,
  CheckCircle2,
  PackageMinus,
  PackageX,
  Pencil,
  RotateCcw,
  Settings2,
  Split,
  TriangleAlert,
  Undo2,
  type LucideIcon,
} from "lucide-react";

import type { AuditEventSpec } from "./format";
import { STOCK_ACT_AUDIT_CODES, stockActPhrase } from "./stock-acts-text";

// Акты из Sheerly в общем журнале (раздел «Номенклатура и склад»). Тексты — в stock-acts-text.ts.

const INFO = "text-brand bg-brand/10";
const SUCCESS = "text-emerald-700 bg-emerald-500/10 dark:text-emerald-400";
const WARNING = "text-amber-700 bg-amber-500/10 dark:text-amber-400";
const DANGER = "text-destructive bg-destructive/10";
const MUTED = "text-muted-foreground bg-muted";

const LOOK: Record<string, [LucideIcon, string]> = {
  "stock.acts.created": [PackageMinus, INFO],
  "stock.acts.updated": [Pencil, INFO],
  "stock.acts.deleted": [PackageX, MUTED],
  "stock.acts.rejected": [Ban, DANGER],
  "stock.acts.payer_set": [Split, INFO],
  "stock.acts.posted": [CheckCircle2, SUCCESS],
  "stock.acts.unposted": [RotateCcw, WARNING],
  "stock.acts.send_failed": [TriangleAlert, WARNING],
  "stock.acts.post_failed": [TriangleAlert, WARNING],
  "stock.acts.settings_saved": [Settings2, INFO],
  "stock.supplies.paid": [BadgeCheck, SUCCESS],
  "stock.supplies.unpaid": [Undo2, WARNING],
};

export const stockActAuditSpecs: Record<string, AuditEventSpec> = Object.fromEntries(
  STOCK_ACT_AUDIT_CODES.map((code) => {
    const [icon, iconClass] = LOOK[code];
    const spec: AuditEventSpec = {
      icon,
      iconClass,
      buildHeadline: (e) => <>{stockActPhrase(code, e.details).text}</>,
      buildDetails: (e) => {
        const { lines } = stockActPhrase(code, e.details);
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
