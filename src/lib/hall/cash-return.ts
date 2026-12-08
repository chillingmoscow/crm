/**
 * Стол закрыли, а чек на кассе открыт: кому предложить «Вернуть за стол». Чей чек — решает база
 * (`openOrders[].reservationId`), команда `crm_hall_cash_return` спрашивает то же самое.
 */
export function closedWithOpenCheck<R extends { id: string; state: string }>(
  orders: readonly { tableId: string; reservationId?: string | null }[],
  reservations: readonly R[],
  tableId: string,
): R[] {
  const ids = new Set(orders.filter((o) => o.tableId === tableId).map((o) => o.reservationId));
  return reservations.filter((r) => r.state === "finished" && ids.has(r.id));
}
