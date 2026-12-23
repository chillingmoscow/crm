/**
 * Что было в акте на момент события — для журнала, когда событие пишет не база, а сверка с Quick
 * Resto. Те же поля, что `private.stock_act_snapshot` (537, 539), кроме склада накладной: он нужен
 * только в записи о правке, а правку пишет база. Фраза журнала одна на оба источника.
 *
 * Без импортов из `@/...`: node:test импортирует файл напрямую.
 */
import { zonedParts } from "../../sales/time.ts";
import type { ActDocRow, ActSnapshot } from "./ports.ts";

const two = (n: number) => String(n).padStart(2, "0");

export function actAuditDetails(
  act: Pick<ActSnapshot, "kind" | "comment" | "occurredAt" | "lines" | "docs" | "reasons" | "supply">,
  timeZone: string,
  /** Документы, о которых событие; по умолчанию — все неудалённые. */
  docs: ActDocRow[] = act.docs.filter((d) => !d.deleted),
): Record<string, unknown> {
  const at = zonedParts(new Date(act.occurredAt), timeZone);
  const number = docs.map((d) => d.qrNumber).filter(Boolean).join(", ");
  const reasonId = act.lines[0]?.reasonExternalId ?? null;
  const reasonTitle = reasonId === null ? undefined : act.reasons.get(reasonId)?.title;
  return {
    kind: act.kind,
    ...(number ? { number } : {}),
    occurredAt: `${at.date} ${two(at.hour)}:${two(at.minute)}`,
    ...(act.comment ? { comment: act.comment } : {}),
    ...(reasonTitle ? { reasonTitle } : {}),
    ...(act.supply
      ? {
          supplier: act.supply.supplierName,
          ...(act.supply.number ? { supplierNumber: act.supply.number } : {}),
          amountCents: act.lines.reduce((sum, l) => sum + (l.amountCents ?? 0), 0),
        }
      : {}),
    // Результат переработки считает база — в журнале только то, что ввёл человек.
    items: act.lines
      .filter((l) => act.kind !== "processing" || l.role === "out")
      .map((l) => ({
        name: l.productName,
        quantity: l.quantity,
        unit: l.measureUnit.name,
        ...(l.amountCents != null ? { amountCents: l.amountCents, vatRate: l.vatRate ?? 0 } : {}),
      })),
  };
}
