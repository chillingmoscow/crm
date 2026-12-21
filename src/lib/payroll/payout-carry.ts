// Автоперенос остатка месяца после второй выплаты (план выплат, этап 3).
// Чистые функции — их гоняет node --test.
//
// Когда окно второй выплаты за M прошло и все строки плана закрыты, остаток
// M каждого сотрудника плана — плюс или минус — переносится на M+1 тем же
// переносом, что и вручную. Сумма — как в ручной панели переноса
// (transferableBalance): переплату, возникшую только из-за ещё не
// проведённой официальной части, не переносим.
//
// Месяц после этого не закрывается: списание разнесли позже, поправили смену,
// премию или KPI, внесли либо отменили выплату — остаток M снова не ноль.
// Такую поправку довозит поздний перенос (`lateCarryItems`).

import { round, statementRows, transferableBalance } from "./calculate.ts";
import { transferReason } from "./transfer-reason.ts";
import type { PayrollData, PayrollTransfer } from "./types.ts";

export type CarryRow = { employee_id: string; amount: number; issued: number; state: string };
export type CarryWaiting = { employee_id: string; remainder: number };
export type CarryItem = { employee_id: string; amount: number; reason: string };

/**
 * Строки, которые держат перенос: по плану выдано не всё, и невыданное всё
 * ещё причитается (свежий расчёт второй выплаты не меньше остатка строки).
 * Выплатили вручную или уменьшили сумму строки до выданного — строка закрыта.
 */
export function carryWaiting(rows: CarryRow[], freshDue: Map<string, number>): CarryWaiting[] {
  return rows.flatMap((row) => {
    const remainder = round(row.amount - row.issued);
    if (row.state === "issued" || remainder <= 0) return [];
    return (freshDue.get(row.employee_id) ?? 0) >= remainder ? [{ employee_id: row.employee_id, remainder }] : [];
  });
}

const nextMonth = (month: string) => {
  const d = new Date(`${month}T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 10);
};

export type CarryHold = { employee_id: string; hold: string };

/**
 * Что перенести: ненулевой остаток M по каждому сотруднику плана, со знаком.
 * Переплату, которую держит ещё не проведённая официальная часть, не
 * переносим, но и не теряем: она уходит в `held`, и перенос повторится,
 * когда официальную выплату проведут.
 */
export function carryItems(
  data: Pick<PayrollData, "employees" | "accruals" | "adjustments" | "payments" | "allocations" | "transfers" | "settings" | "officialExpected">,
  month: string,
  employeeIds: string[],
  target = nextMonth(month),
): { items: CarryItem[]; held: CarryHold[] } {
  const ids = new Set(employeeIds);
  const items: CarryItem[] = [];
  const held: CarryHold[] = [];
  for (const row of statementRows(
    data.employees.filter((e) => ids.has(e.id)),
    data.accruals, data.adjustments, data.payments, data.allocations, month,
    data.transfers, data.settings?.starts_on ?? month, data.officialExpected ?? [],
  )) {
    const { amount, blockedByOfficial } = transferableBalance(row);
    if (blockedByOfficial) {
      held.push({ employee_id: row.employee.id, hold: "переплата ждёт проведения официальной части" });
      continue;
    }
    if (Math.round(amount * 100) === 0) continue;
    items.push({
      employee_id: row.employee.id,
      amount: round(amount * Math.sign(row.remaining)),
      reason: transferReason(row.remaining, month, target),
    });
  }
  return { items, held };
}

/**
 * Куда уходят поздние поправки: в месяц после последнего перенесённого. Поправка
 * октября в декабре едет сразу туда, а не цепочкой через рассчитанный ноябрь.
 */
export function lateCarryTarget(carriedMonths: string[]): string | null {
  const last = [...carriedMonths].sort().at(-1);
  return last ? nextMonth(last) : null;
}

/** Последний перенос из месяца человек отменил: остаток оставлен там намеренно, сами его не трогаем. */
function keptByHand(transfers: PayrollTransfer[], employeeId: string, month: string): boolean {
  const last = transfers
    .filter((t) => t.employee_id === employeeId && t.from_month === month)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
    .at(-1);
  return last?.state === "cancelled";
}

/**
 * Поправки месяца, остаток которого уже перенесён: то же, что `carryItems`, но в
 * `target` и без тех, у кого перенос из этого месяца отменили вручную.
 */
export function lateCarryItems(
  data: Parameters<typeof carryItems>[0],
  month: string,
  target: string,
  employeeIds: string[],
): { items: CarryItem[]; held: CarryHold[] } {
  return carryItems(data, month, employeeIds.filter((id) => !keptByHand(data.transfers, id, month)), target);
}
