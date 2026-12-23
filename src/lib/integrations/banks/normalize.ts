import type { BankErrorKind, BankOperation } from "./types.ts";

/** Что делать с ошибкой: менять ключи, подождать или разбираться с ответом банка. */
function kindOf(status: number): BankErrorKind {
  if (status === 401 || status === 403) return "access";
  if (status === 202 || status === 408 || status === 429 || status >= 500) return "temporary";
  return "data";
}

export class BankError extends Error {
  readonly status: number;
  readonly requestId: string | null;
  readonly kind: BankErrorKind;
  constructor(message: string, status = 0, requestId: string | null = null, kind: BankErrorKind = kindOf(status)) {
    super(message);
    this.name = "BankError";
    this.status = status;
    this.requestId = requestId;
    this.kind = kind;
  }
}

/** Банк ответил, но сводки за этот день у него нет. За сегодня это не сбой: она ещё не готова. */
export class NoStatementError extends BankError {}

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new BankError("Банк вернул неожиданный формат данных. Загрузка остановлена.");
  return value as Record<string, unknown>;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function money(value: unknown): string {
  // Never round a bank amount silently or pass NaN/Infinity to PostgreSQL.
  if (typeof value !== "number" && typeof value !== "string") throw new BankError("В ответе банка отсутствует сумма.");
  const s = String(value);
  if (!/^-?\d{1,13}(?:\.\d{1,2})?$/.test(s)) throw new BankError("Банк вернул некорректную сумму.");
  return Number(s).toFixed(2);
}

/**
 * Цифра, которую банк посчитал сам: оборот или остаток. В отличие от суммы операции, может прийти
 * с хвостом дробной арифметики: 0.30000000000000004.
 */
export function controlMoney(value: unknown): string | null {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || Math.abs(n) >= 1e13) return null;
  const rounded = Math.round(n * 100) / 100;
  return Math.abs(rounded - n) < 1e-4 ? (rounded === 0 ? 0 : rounded).toFixed(2) : null;
}

/** Остаток счёта: банк считает его сам, поэтому хвост дробной арифметики терпим, а пропуск — нет. */
export function balanceMoney(value: unknown): string {
  const v = controlMoney(value);
  if (v === null) throw new BankError("Банк не назвал остаток счёта. Загрузка остановлена.");
  return v;
}

export function controlCount(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * Одна операция на двух страницах выписки — одна операция. Разные под одним номером — ошибка:
 * записать одну из них значило бы молча потерять другую.
 */
export function uniqueOperations(operations: BankOperation[]): BankOperation[] {
  const seen = new Map<string, BankOperation>();
  for (const op of operations) {
    const same = seen.get(op.external_id);
    if (same && (same.amount !== op.amount || same.direction !== op.direction || same.occurred_at !== op.occurred_at))
      throw new BankError("Банк прислал две разные операции под одним номером. Загрузка остановлена.");
    seen.set(op.external_id, op);
  }
  return [...seen.values()];
}

function timestamp(value: unknown, moscow = false): string {
  let s = text(value);
  if (!s) throw new BankError("В операции банка отсутствует дата.");
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s += "T00:00:00";
  if (!/(?:Z|[+-]\d{2}:\d{2})$/.test(s)) {
    if (!moscow) throw new BankError("В операции банка не указан часовой пояс.");
    s += "+03:00";
  }
  const d = new Date(s);
  if (!Number.isFinite(d.getTime())) throw new BankError("Банк вернул некорректную дату операции.");
  return d.toISOString();
}

export function normalizeTbank(value: unknown, account: string): BankOperation | null {
  const r = record(value);
  if (r.accountNumber !== account) throw new BankError("Операция относится к другому банковскому счёту. Загрузка остановлена.");
  if (r.operationStatus !== "Transaction") return null;
  if (!["643", "810"].includes(String(r.accountCurrencyDigitalCode))) throw new BankError("Для этого подключения поддерживаются только рублёвые счета.");
  if (r.typeOfOperation !== "Credit" && r.typeOfOperation !== "Debit") throw new BankError("Неизвестное направление банковской операции.");
  const id = text(r.operationId);
  if (!id) throw new BankError("В операции банка отсутствует идентификатор.");
  const direction = r.typeOfOperation === "Credit" ? "income" : "expense";
  const other = record((direction === "income" ? r.payer : r.receiver) ?? {});
  const amount = money(r.accountAmount);
  if (Number(amount) <= 0) throw new BankError("Банк вернул неположительную сумму операции.");
  return {
    external_id: id, occurred_at: timestamp(r.operationDate), direction, amount, currency: "RUB",
    description: text(r.payPurpose) ?? text(r.description) ?? "",
    counterparty_name: text(other.name), counterparty_inn: text(other.inn), counterparty_account: text(other.acct),
    document_number: text(r.documentNumber), payload: r,
  };
}

export function normalizeSber(value: unknown): BankOperation {
  const r = record(value), a = record(r.amount);
  if (a.currencyName !== "RUB" && a.currencyName !== "RUR") throw new BankError("Для этого подключения поддерживаются только рублёвые счета.");
  if (r.direction !== "CREDIT" && r.direction !== "DEBIT") throw new BankError("Неизвестное направление банковской операции.");
  const id = text(r.uuid);
  if (!id) throw new BankError("В операции Сбера отсутствует идентификатор.");
  const direction = r.direction === "CREDIT" ? "income" : "expense";
  const other = record(r.rurTransfer ?? {}), prefix = direction === "income" ? "payer" : "payee";
  const amount = money(a.amount);
  if (Number(amount) <= 0) throw new BankError("Банк вернул неположительную сумму операции.");
  return {
    external_id: id, occurred_at: timestamp(r.operationDate, true), direction, amount, currency: "RUB",
    description: text(r.paymentPurpose) ?? "", counterparty_name: text(other[`${prefix}Name`]),
    counterparty_inn: text(other[`${prefix}Inn`]), counterparty_account: text(other[`${prefix}Account`]),
    document_number: text(r.number), payload: r,
  };
}

export function moscowDay(now = new Date()): string {
  return new Date(now.getTime() + 3 * 3600_000).toISOString().slice(0, 10);
}

export function shiftDay(day: string, delta: number): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) + delta * 86400_000).toISOString().slice(0, 10);
}
