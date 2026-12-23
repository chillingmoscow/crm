/**
 * Справочники накладных: поставщики, ставки НДС и счета оплаты из Quick Resto. Один набор на аккаунт. Пустой ответ
 * «всё удалили» не означает — это скорее сбой чтения (как у причин списания).
 */
import type { LooseDb } from "@/lib/supabase/loose";
import { fetchAllRows } from "../../supabase/fetch-all.ts";

type Raw = Record<string, unknown>;
export type SupplierRow = { external_id: string; class_name: string; title: string; deleted: boolean };
export type VatRow = { external_id: number; value: number; deleted: boolean };

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

export function parseSuppliers(rows: Raw[]): SupplierRow[] {
  return rows.flatMap((row) => {
    const className = text(row.className);
    if (typeof row.id !== "number" || !className) return [];
    const title = text(row.shortName) || text(row.fullName) || `Поставщик №${row.id}`;
    return [{ external_id: String(row.id), class_name: className, title, deleted: row.deleted === true }];
  });
}

export function parseVatRates(rows: Raw[]): VatRow[] {
  return rows.flatMap((row) => {
    if (typeof row.id !== "number" || typeof row.value !== "number") return [];
    // Накладная вводится суммой с НДС: ставка «сверху» дала бы другую сумму.
    if (row.taxType !== undefined && row.taxType !== null && row.taxType !== "priceIncludesVat") return [];
    return [{ external_id: row.id, value: row.value, deleted: row.deleted === true }];
  });
}

export type PaymentAccountRow = { external_id: number; title: string; deleted: boolean };
export function parsePaymentAccounts(rows: Raw[]): PaymentAccountRow[] {
  return rows.flatMap((row) =>
    typeof row.id === "number" ? [{ external_id: row.id, title: text(row.name) || `Счёт №${row.id}`, deleted: row.deleted === true }] : [],
  );
}

/** Что записать: новое, изменённое и пропавшее из Quick Resto (`deleted`). */
export function diffDirectory<T extends { external_id: string | number; deleted: boolean }>(
  current: T[],
  incoming: T[],
): T[] {
  if (incoming.length === 0) return [];
  const key = (row: T) => String(row.external_id);
  const known = new Map(current.map((row) => [key(row), row]));
  const seen = new Set(incoming.map(key));
  const changed = incoming.filter((row) => {
    const before = known.get(key(row));
    return !before || (Object.keys(row) as Array<keyof T>).some((field) => before[field] !== row[field]);
  });
  const gone = current.filter((row) => !row.deleted && !seen.has(key(row))).map((row) => ({ ...row, deleted: true }));
  return [...changed, ...gone];
}

async function save<T extends { external_id: string | number; deleted: boolean }>(
  admin: LooseDb,
  accountId: string,
  table: string,
  current: T[],
  incoming: T[],
) {
  const rows = diffDirectory(current, incoming);
  if (rows.length === 0) return;
  const now = new Date().toISOString();
  const { error } = await admin.from(table).upsert(
    rows.map((row) => ({ account_id: accountId, ...row, synced_at: now })),
    { onConflict: "account_id,external_id" },
  );
  if (error) throw new Error(`Не удалось сохранить справочник: ${error.message}`);
}

export async function syncSupplyDirectories(
  admin: LooseDb,
  input: { accountId: string; providers: Raw[]; vatRates: Raw[] },
): Promise<void> {
  const [suppliers, rates] = await Promise.all([
    fetchAllRows<SupplierRow>(() =>
      admin
        .from<SupplierRow[]>("stock_suppliers")
        .select("external_id,class_name,title,deleted")
        .eq("account_id", input.accountId),
    ),
    admin
      .from<VatRow[]>("stock_vat_rates")
      .select("external_id,value,deleted")
      .eq("account_id", input.accountId),
  ]);
  if (rates.error) throw new Error(`Не удалось прочитать ставки НДС: ${rates.error.message}`);
  await save(admin, input.accountId, "stock_suppliers", suppliers, parseSuppliers(input.providers));
  await save(
    admin,
    input.accountId,
    "stock_vat_rates",
    (rates.data ?? []).map((row) => ({ ...row, external_id: Number(row.external_id), value: Number(row.value) })),
    parseVatRates(input.vatRates),
  );
}

export async function syncPaymentAccounts(admin: LooseDb, input: { accountId: string; accounts: Raw[] }): Promise<void> {
  const current = await admin
    .from<PaymentAccountRow[]>("stock_payment_accounts")
    .select("external_id,title,deleted")
    .eq("account_id", input.accountId);
  if (current.error) throw new Error(`Не удалось прочитать счета оплаты: ${current.error.message}`);
  await save(
    admin,
    input.accountId,
    "stock_payment_accounts",
    (current.data ?? []).map((row) => ({ ...row, external_id: Number(row.external_id) })),
    parsePaymentAccounts(input.accounts),
  );
}
