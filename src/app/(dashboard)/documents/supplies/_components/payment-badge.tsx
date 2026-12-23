import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import type { SupplyRow } from "@/lib/supplies/types";

/** Статус оплаты — одни и те же слова в таблице, панели и фильтре. */
export const PAYMENT: Record<
  SupplyRow["payment"]["state"],
  { label: string; tone: StatusTone; tip: string }
> = {
  paid: {
    label: "Оплачено",
    tone: "success",
    tip: "Связанные расходы покрывают сумму накладной",
  },
  partial: {
    label: "Частично",
    tone: "warning",
    tip: "Связанные расходы покрывают только часть суммы",
  },
  review: {
    label: "Проверить оплату",
    tone: "warning",
    tip: "Связанный расход или сумма накладной изменились",
  },
  marked: {
    label: "Отмечена",
    tone: "info",
    tip: "Отмечена оплаченной в Quick Resto, расход в финансах ещё не связан",
  },
  checking: {
    label: "Проверяем",
    tone: "warning",
    tip: "Проверяем, записалась ли отметка об оплате в Quick Resto",
  },
  unlinked: {
    label: "Не связана",
    tone: "neutral",
    tip: "Расход ещё не связан с накладной",
  },
};

export function PaymentBadge({ row }: { row: SupplyRow }) {
  const p = PAYMENT[row.payment.state];
  return (
    <StatusBadge tone={p.tone} tip={p.tip}>
      {p.label}
    </StatusBadge>
  );
}
