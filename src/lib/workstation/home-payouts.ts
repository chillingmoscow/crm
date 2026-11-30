// Блок «Выплаты сегодня» на главной станции: строки наличных рабочего дня из
// `station_home_payouts()` / `station_payout_hand_out()` (миграция 462).
// «Выдал(а)» — только отметка «отдал(а) на руки»: деньги и строку плана не меняет.

export type StationPayoutState = "planned" | "partial" | "issued";

export type StationPayoutRow = {
  rowId: string;
  planId: string;
  employeeId: string;
  name: string;
  /** Сумма по плану. */
  amount: number;
  /** Выдано системой (14:00 или кнопкой в «Зарплате»). */
  issued: number;
  state: StationPayoutState;
  handedOutAt: string | null;
  handedOutByName: string | null;
};

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** Одна строка ответа функции; null — не строка выплаты. */
export function payoutRow(raw: unknown): StationPayoutRow | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const rowId = str(r.rowId);
  if (!rowId) return null;
  const state = r.state === "issued" || r.state === "partial" ? r.state : "planned";
  return {
    rowId,
    planId: str(r.planId) ?? "",
    employeeId: str(r.employeeId) ?? "",
    name: str(r.name) ?? "Сотрудник",
    amount: num(r.amount),
    issued: num(r.issued),
    state,
    handedOutAt: str(r.handedOutAt),
    handedOutByName: str(r.handedOutByName),
  };
}

export function payoutRows(raw: unknown): StationPayoutRow[] {
  return Array.isArray(raw) ? raw.map(payoutRow).filter((r): r is StationPayoutRow => r !== null) : [];
}

export type PayoutRowView = {
  /** Сумма в строке: выданное системой, а до выдачи — по плану. */
  amount: number;
  /** planned — ещё не выдано системой (серым, без кнопки); ready — кнопка «Выдал(а)»; done — отдано на руки. */
  kind: "planned" | "ready" | "done";
  note: string | null;
};

function clock(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone }).format(
    new Date(iso),
  );
}

export function payoutRowView(row: StationPayoutRow, timezone: string): PayoutRowView {
  if (row.state === "planned") return { amount: row.amount, kind: "planned", note: "Будет выдано в 14:00" };
  if (!row.handedOutAt) return { amount: row.issued, kind: "ready", note: null };
  const who = row.handedOutByName ? ` · ${row.handedOutByName}` : "";
  return { amount: row.issued, kind: "done", note: `Отдано ${clock(row.handedOutAt, timezone)}${who}` };
}
