import { emptyMetrics, type Metrics, type SalesSettings } from "./types.ts";
export type Order = {
  id: number;
  payer_id: number | null;
  gross: number;
  returned: boolean;
  deleted: boolean;
  status: string;
};
export type OrderDetail = {
  id: number;
  returned: boolean;
  deleted: boolean;
  service: number;
  /** Стол чека (id и название в Quick Resto); null, если стола нет. */
  table_id?: number | null;
  table_title?: string | null;
  /** Открытие и закрытие чека, ISO с зоной; null, если время не разобрать. */
  opened_at?: string | null;
  closed_at?: string | null;
  lines: {
    product_id: number;
    amount: number;
    quantity: number;
    /** Вид позиции по классу товара Quick Resto; отсутствует, если класса нет. */
    kind?: LineKind;
  }[];
};
export type LineKind = "dish" | "modifier" | "other";
/** Вид строки по суффиксу класса товара; без класса — undefined. */
function lineKind(product: unknown): LineKind | undefined {
  const className = (product as { className?: unknown } | null)?.className;
  if (typeof className !== "string" || className === "") return undefined;
  if (className.endsWith(".Dish")) return "dish";
  if (className.endsWith(".Modifier")) return "modifier";
  return "other";
}
export function number(value: unknown, name: string): number {
  if (value == null || value === "" || typeof value === "boolean")
    throw new Error(`Нет числового значения: ${name}`);
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`Некорректная сумма: ${name}`);
  return n;
}
export const round = (n: number) =>
  Math.round((n + Number.EPSILON) * 100) / 100;
export function validOrder(o: Order) {
  return (
    !o.returned &&
    !o.deleted &&
    ![
      "cancelled",
      "canceled",
      "returned",
      "deleted",
      "void",
      "voided",
      "refunded",
    ].includes(o.status.toLowerCase())
  );
}
export function normalizeOrder(row: Record<string, unknown>): Order {
  const o = (row.object ?? row) as Record<string, unknown>;
  const payer = o.payer as { id?: number } | null;
  return {
    id: number(o.id, "id чека"),
    payer_id: payer?.id == null ? null : number(payer.id, "payer.id"),
    gross: number(o.frontTotalPrice, "сумма чека"),
    returned: o.returned === true,
    deleted: o.deleted === true,
    status: String(o.status ?? o.state ?? ""),
  };
}
const QR_ISO_ZONED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(Z|[+-]\d{2}(:?\d{2})?)$/i;
/** Нижний предел времени Quick Resto — как в private.crm_guest_check_ts (миграция 480). */
const QR_TIME_MIN_MS = Date.UTC(2010, 0, 1);
/** Верхний предел — сейчас плюс двое суток, тоже как в базе. */
const QR_TIME_AHEAD_MS = 2 * 24 * 60 * 60 * 1000;
/** Вид времени Quick Resto знаком: число мс (числом или строкой цифр) или ISO с поясом.
 * Знакомый вид с неправдоподобным значением — не сбой формата: `qrTime` вернёт null. */
export function qrTimeFormatKnown(value: unknown): boolean {
  if (typeof value === "number") return true;
  if (typeof value !== "string") return false;
  const t = value.trim();
  return /^\d+$/.test(t) || QR_ISO_ZONED.test(t);
}
/** Время Quick Resto (мс или ISO с зоной) в ISO; иначе null. Значения вне пределов
 * [2010-01-01 UTC; сейчас + 2 суток] — тоже null (пределы те же, что в базе). Живая
 * проверка 01.12.2026: front.orders отдаёт createDate/tableOrderCreateTime строкой
 * "2026-11-30T23:59:47.000Z". */
export function qrTime(value: unknown, now: number = Date.now()): string | null {
  if (typeof value === "string" && value.trim() === "") return null;
  if (!qrTimeFormatKnown(value)) return null;
  const t = typeof value === "string" ? value.trim() : value;
  const ms = typeof t === "number" ? t : /^\d+$/.test(t as string) ? Number(t) : new Date(t as string).getTime();
  if (!Number.isFinite(ms) || ms < QR_TIME_MIN_MS || ms > now + QR_TIME_AHEAD_MS) return null;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
export function normalizeDetail(
  raw: Record<string, unknown>,
  id: number,
): OrderDetail {
  const d = (raw.data ?? raw) as Record<string, unknown>;
  if (!Array.isArray(d.orderItemList))
    throw new Error(`Нет позиций чека ${id}`);
  if (d.id != null && Number(d.id) !== id)
    throw new Error("Детали относятся к другому чеку");
  const table = d.table as { id?: unknown; title?: unknown } | null | undefined;
  const tableId = table?.id == null || table.id === "" ? NaN : Number(table.id);
  return {
    id,
    returned: d.returned === true,
    deleted: d.deleted === true,
    service: number(d.frontTotalAbsoluteCharge ?? 0, "сервисный сбор"),
    table_id: Number.isFinite(tableId) ? tableId : null,
    table_title: table?.title == null ? null : String(table.title),
    opened_at: qrTime(d.tableOrderCreateTime),
    closed_at: qrTime(d.createDate),
    lines: d.orderItemList.map((l: Record<string, unknown>) => {
      const kind = lineKind(l.product);
      return {
        product_id: number((l.product as { id?: number })?.id, "позиция чека"),
        amount:
          number(l.totalPrice, "сумма позиции") -
          number(l.totalAbsoluteDiscount ?? 0, "скидка") +
          number(l.totalAbsoluteCharge ?? 0, "надбавка"),
        quantity: number(l.amount ?? 0, "количество"),
        ...(kind === undefined ? {} : { kind }),
      };
    }),
  };
}
export function calculateOrders(
  orders: Order[],
  details: OrderDetail[],
  staffIds: number[],
  settings: SalesSettings,
): Metrics {
  return calculateOrdersDetailed(orders, details, staffIds, settings).metrics;
}

/**
 * Показатели смены и число гостевых чеков (действующие чеки без Staff).
 * Гостевые чеки — знаменатель среднего чека гостя: оборот уже считается без
 * Staff, а в «Количестве чеков» Staff есть. Число хранится в сводке смены,
 * а не среди показателей: его не исправляют вручную.
 */
type LineSettings = Pick<SalesSettings, "tip_products" | "deposit_products" | "parking_product_ids">;
/** Чаевые и депозиты: строка не продажа и нигде не учитывается. */
export function isTipOrDepositLine(line: { product_id: number }, settings: LineSettings): boolean {
  const pid = String(line.product_id);
  return pid in settings.tip_products || pid in settings.deposit_products;
}
/** Строка не продажа: чаевые, депозит или парковка (парковку смена считает отдельно). */
export function isNonSalesLine(line: { product_id: number }, settings: LineSettings): boolean {
  return isTipOrDepositLine(line, settings) || settings.parking_product_ids.includes(line.product_id);
}

export function calculateOrdersDetailed(
  orders: Order[],
  details: OrderDetail[],
  staffIds: number[],
  settings: SalesSettings,
): { metrics: Metrics; guestChecks: number } {
  const m = emptyMetrics();
  const staff = new Set(staffIds);
  const byId = new Map(details.map((d) => [d.id, d]));
  if (
    new Set(orders.map((o) => o.id)).size !== orders.length ||
    byId.size !== details.length ||
    orders.length !== details.length
  )
    throw new Error("Неполные или повторяющиеся чеки");
  let turnover = 0,
    service = 0,
    parking = 0,
    staffAmount = 0,
    count = 0,
    staffCount = 0;
  for (const o of orders) {
    const d = byId.get(o.id);
    if (!d) throw new Error(`Нет деталей чека ${o.id}`);
    if (!validOrder(o) || d.returned || d.deleted) continue;
    count++;
    service += d.service;
    if (o.payer_id !== null && staff.has(o.payer_id)) {
      staffAmount += o.gross;
      staffCount++;
      continue;
    }
    for (const line of d.lines) {
      if (isTipOrDepositLine(line, settings)) continue;
      if (settings.parking_product_ids.includes(line.product_id)) {
        parking += line.amount;
        continue;
      }
      turnover += line.amount;
    }
    turnover -= d.service;
  }
  // Legacy Shifts rounds each final metric to whole rubles, not each line.
  m.turnover = Math.round(turnover);
  m.service = Math.round(service);
  m.parking = Math.round(parking);
  m.staff_checks = Math.round(staffAmount);
  m.checks = count;
  return { metrics: m, guestChecks: count - staffCount };
}
export function zMetrics(
  reports: Record<string, unknown>[],
  settings: SalesSettings,
) {
  let tips = 0,
    deposits = 0;
  for (const raw of reports) {
    const report = (raw.data ?? raw) as Record<string, unknown>;
    if (!Array.isArray(report.productOutgoing))
      throw new Error("В кассовом отчёте отсутствуют позиции");
    for (const it of report.productOutgoing as Record<string, unknown>[]) {
      const pid = String((it.product as { id?: number })?.id);
      if (pid in settings.tip_products)
        tips +=
          number(it.amount, "количество чаевых") * settings.tip_products[pid];
      if (pid in settings.deposit_products)
        deposits +=
          number(it.amount, "количество депозитов") *
          settings.deposit_products[pid];
    }
  }
  return { tips: Math.round(tips), deposits: Math.round(deposits) };
}
