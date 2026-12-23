export type BankProvider = "tbank" | "sber";

export type BankCredentials = {
  /** У Сбера выдаётся при первом обновлении ключей, владелец его не вводит. */
  token: string;
  clientId?: string;
  clientSecret?: string;
  /** Новый Client secret, который уже могли отправить Сберу, но ответа ещё не записали. */
  nextSecret?: string;
  /** День последней попытки смены: чаще раза в сутки не пробуем. */
  secretTriedOn?: string;
  refreshToken?: string;
  pfx?: string;
  passphrase?: string;
  ca?: string;
  expiresAt?: number;
};

export type BankOperation = {
  external_id: string;
  occurred_at: string;
  direction: "income" | "expense";
  amount: string;
  currency: "RUB";
  description: string;
  counterparty_name: string | null;
  counterparty_inn: string | null;
  counterparty_account: string | null;
  document_number: string | null;
  payload: Record<string, unknown>;
};

/** Цифры дня, которые назвал сам банк. null — не назвал, сверять не с чем. */
export type BankTotals = {
  opening: string | null;
  closing: string | null;
  income: string | null;
  expense: string | null;
  income_count: number | null;
  expense_count: number | null;
};

export type BankDay = { operations: BankOperation[]; balance: string; totals: BankTotals };

export type BankErrorKind = "access" | "temporary" | "data";

export type BankConnection = {
  id: string;
  account_id: string;
  bank_account_id: string;
  /** Номер, для которого вводили ключи. */
  account_number: string;
  provider: BankProvider;
  status: "unverified" | "active" | "paused" | "error";
  sync_from: string;
  next_day: string;
  secret_expires_on: string | null;
  certificate_expires_on: string | null;
  last_synced_at: string | null;
  completed_at: string | null;
  deep_read_on: string | null;
  bank_balance: string | null;
  balance_at: string | null;
  last_error: string | null;
  error_kind: BankErrorKind | null;
  failing_since: string | null;
  verified_at: string | null;
  credentials_encrypted: string;
  credentials_iv: string;
  credentials_tag: string;
};

export type BankConnectionView = Omit<BankConnection,
  "account_number" | "credentials_encrypted" | "credentials_iv" | "credentials_tag"
>;

export type BankAccountOption = {
  id: string;
  name: string;
  last4: string;
  legal_name: string;
  inn: string | null;
};

/** Строка сверки дня: наши суммы и найденное расхождение с банком. */
export type BankDayRow = {
  day: string;
  income: number;
  expense: number;
  income_count: number;
  expense_count: number;
  bank_opening: number | null;
  bank_closing: number | null;
  bank_income: number | null;
  bank_expense: number | null;
  final: boolean;
  problem: "turnover" | "balance" | "opening" | null;
};

export type BankOperationRow = {
  id: string;
  occurred_at: string;
  direction: "income" | "expense";
  amount: number;
  description: string;
  counterparty_name: string | null;
  document_number: string | null;
  removed_at: string | null;
};
