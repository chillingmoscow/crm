import { StatusBadge } from "@/components/ui/status-badge";
import { GUEST_STATUSES, type GuestStatus } from "@/lib/guests/status";

/** Статус гостя (миграция 481) — бейджем с тоном статуса; подсказка — что он значит. */
export function GuestStatusBadge({
  status,
  tip,
  className,
}: {
  status: GuestStatus;
  tip?: string;
  className?: string;
}) {
  const s = GUEST_STATUSES[status];
  return (
    <StatusBadge tone={s.tone} tip={tip ?? s.hint} className={className}>
      {s.label}
    </StatusBadge>
  );
}
