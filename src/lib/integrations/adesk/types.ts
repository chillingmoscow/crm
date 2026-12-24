/** Строка `adesk_mirrors` без захвата. */
export type AdeskMirror = {
  account_id: string;
  enabled: boolean;
  full_next: string | null;
  full_read_at: string | null;
  last_synced_at: string | null;
  matched_at: string | null;
  adesk_total: number | null;
  our_total: number | null;
  problem_since: string | null;
  created_at: string;
  last_error: string | null;
  error_kind: "access" | "temporary" | "data" | null;
  failing_since: string | null;
};

/** Суммы — строками, как их отдаёт Adesk: складывает и сравнивает только база. */
export type AdeskOperation = {
  adesk_id: number;
  operation_date: string;
  accrual_date: string;
  direction: "income" | "expense";
  amount: string;
  currency: string;
  bank_account: number;
  category: number | null;
  contractor: number | null;
  project: number | null;
  description: string;
  is_planned: boolean;
  transfer_id: number | null;
  paired_id: number | null;
  parts: AdeskPart[] | null;
  details: Record<string, unknown>;
};

export type AdeskPart = { amount: string; accrual_date: string; category: number | null; contractor: number | null; details: Record<string, unknown> };

export type AdeskAccount = { adesk_id: number; name: string; currency: string; closed: boolean; initial_amount: string; amount: string; data: Record<string, unknown> };

export type AdeskRef = { kind: "category" | "contractor" | "legal_entity" | "project"; adesk_id: number; name: string; data: Record<string, unknown> };

export type AdeskRequisites = { adesk_id: number; inn: string | null; kpp: string | null; legal_name: string | null };
/** Не прочиталось: это не «ИНН нет». */
export type AdeskRequisitesFailed = { adesk_id: number; failed: true };

export type AdeskAccountRow = { adesk_id: number; name: string; currency: string; closed: boolean; amount: number; our_amount: number | null };
export type AdeskMonthRow = { month: string; income: number; expense: number; transfers: number; operations: number };
