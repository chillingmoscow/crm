export type Rate = { base: number | null; percent: number | null };
export type Rates = Record<string, Record<string, Rate>>;
export type PayModel = {
  role_id?: string | null;
  is_role_default?: boolean;
  shift_pay?: boolean;
  extras_enabled?: boolean;
  id: string;
  name: string;
  role_name: string;
  basis: "turnover" | "hookah" | "bar" | "none";
  tips: boolean;
  experience: boolean;
  knowledge_amount: number;
  food_amount: number;
  cleaner_bonus: number;
  quickresto_role_id: number | null;
  monthly_amount: number;
  archived: boolean;
  /** Пониженная ставка новичка: сколько месяцев от даты трудоустройства; 0 или нет — выключено. */
  probation_months?: number;
  /** На сколько рублей меньше выход в эти месяцы. */
  probation_base_cut?: number;
  /** На сколько процентных пунктов меньше процент от продаж в эти месяцы. */
  probation_percent_cut?: number;
};
export type PayEmployee = {
  avatar_url?: string | null;
  /** Цвет подразделения должности (`departments.icon_color`): круг под инициалами. */
  department_color?: string | null;
  /** Сейчас на смене (график и отметки): точка на аватаре. Заполняет только обзор зарплаты. */
  on_shift?: boolean;
  id: string;
  account_id: string;
  venue_id: string;
  quickresto_id: number | null;
  name: string;
  local_user_id: string | null;
  role_id?: string | null;
  role_name: string;
  model_id: string | null;
  hired_on: string | null;
  experience_offset_months: number;
  casual?: boolean;
  /** ПИН кассы и станции подменного; в браузер — только с people.edit_staff (иначе null). */
  quickresto_pin?: string | null;
  /** ПИН у подменного есть (само значение может быть скрыто). */
  has_quickresto_pin?: boolean;
  attendance_source?: AttendanceSource;
  /** График выплат (план выплат); по умолчанию «Основной». */
  payout_schedule?: "main" | "cleaner" | "transfer";
  active: boolean;
  opening_balance: number;
  opening_confirmed: boolean;
};
export type PayRule = {
  id: string;
  model_id: string;
  employee_id: string | null;
  valid_from: string;
  rates: Rates;
  experience_steps: Record<string, number>;
  created_at: string;
  created_by?: string | null;
  change_reason?: string | null;
  monthly_amount: number | null;
  tenure_requires_exam: boolean;
  config: Partial<
    Pick<
      PayModel,
      | "shift_pay"
      | "extras_enabled"
      | "basis"
      | "tips"
      | "experience"
      | "knowledge_amount"
      | "food_amount"
      | "cleaner_bonus"
      | "probation_months"
      | "probation_base_cut"
      | "probation_percent_cut"
    >
  >;
};
/** Откуда берётся приход: касса Quick Resto, рабочая станция, график или «не участвует». */
export type AttendanceSource = "quickresto" | "workstation" | "schedule" | "excluded";
/** Отметка прихода на рабочей станции (payroll_station_marks). */
export type StationMark = {
  fact_id: number;
  employee_id: string;
  business_date: string;
  shift_id: string | null;
  marked_at: string;
};
export type AttendanceRule = {
 id:string;employee_id:string;source:AttendanceSource;valid_from:string;reason:string;created_by:string|null;created_at:string;
};
/** Версия настройки должности «Отмечает приход» для сотрудника (`payroll_role_mark_rules`, миграция 492). */
export type RoleMarkRule = {
  id:string;employee_id:string;valid_from:string;marks:boolean;created_at:string;
};
export type Attendance = {
  source?: "schedule" | "quickresto" | "workstation";
  id: string;
  business_date: string;
  external_id: number;
  employee_id: string | null;
  starts_at: string;
  ends_at: string | null;
  shift_id: string | null;
  role_name: string;
  status:
    | "confirmed"
    | "missing"
    | "deviation"
    | "unplanned"
    | "open"
    | "unlinked"
    | "ignored";
  issue: string | null;
  reviewed_by: string | null;
  review_reason: string | null;
  version: number;
};
export type Component = {
  kind: string;
  label: string;
  amount: number | null;
  basis: string;
  source: string;
};
export type Accrual = {
  id: string;
  employee_id: string;
  business_date: string;
  period_id: string;
  rule_version_id: string | null;
  components: Component[];
  salary: number;
  tips: number;
  status: "review" | "ready" | "approved";
  issues: string[];
  calculation_snapshot: Record<string, unknown>;
  updated_at: string;
};
export type Adjustment = {
  medium?: "money" | "bonus" | "none";
  managed?: boolean;
  deleted_at?: string | null;
  created_at?: string;
  created_by?: string | null;
  origin?: string;
  external_state?: "not_required" | "pending" | "done" | "review";
  /** Возврат бонусов Quick Resto, поставленный при удалении записи и ещё не законченный. */
  bonus_return?: "pending" | "review";
  /** Комментарий сотрудника, который ждёт ответа (id); только у тех, кто проверяет начисления. */
  open_comment?: string;
  id: string;
  employee_id: string;
  business_date: string;
  kind: string;
  amount: number;
  reason: string;
  source_ref: string | null;
  approved: boolean;
};
export type Cashbox = {
  id: string;
  external_id: number;
  business_date: string;
  amount: number;
  occurred_at: string;
  comment: string;
  kkm_id: number;
  state: "review" | "ready" | "posted" | "ignored" | "cancelled";
  rounding: number;
  recognition: "exact" | "ambiguous";
  source_error: string | null;
};
export type Payment = {
  id: string;
  bonus_adjustment_id?: string | null;
  transaction_id: string | null;
  cashbox_id: string | null;
  kind: "salary" | "advance" | "tips";
  amount: number;
  state: "posted" | "cancelled";
  note: string;
  occurred_at: string;
  created_at: string;
  /** Месяц официальной (бухгалтерской) выплаты, YYYY-MM-01; null — обычная выплата. */
  official_month?: string | null;
  /** Официальная запись «Получено через агентство»: без операции в финансах и налога. */
  agency?: boolean;
};
/**
 * Ожидаемая, ещё не проведённая официальная часть за месяц
 * (`payroll_official_expected`). `gross` null — сумма месяца увольнения
 * уточняется вручную.
 */
export type OfficialExpected = {
  employee_id: string;
  employment_id: string;
  /** YYYY-MM-01 */
  month: string;
  kind: "full" | "first" | "final";
  gross: number | null;
  days_paid: number | null;
  days_in_month: number;
  /** Оформление «Платит агентство»: сотрудник получит сумму через агентство, без налога. */
  agency: boolean;
};
/** Период официального оформления — для выбора «Официальная часть» в форме выплаты. */
export type OfficialEmploymentSpan = {
  id: string;
  employee_id: string;
  starts_on: string;
  ends_on: string | null;
  /** «Платит агентство»: запись без счёта и налога. */
  agency?: boolean;
};
/** Mirror of a payout in Adesk; only payouts made in the app are queued. */
export type AdeskSync = {
  payment_id: string;
  state: "pending" | "sending" | "synced" | "error" | "review";
  adesk_id: number | null;
  attempts: number;
  last_error: string | null;
  synced_at: string | null;
};
export type Allocation = {
  employee_id: string;
  payment_id: string;
  accrual_id: string | null;
  month: string;
  amount: number;
  settled_amount: number;
};
export type PaySettings = {
  schedule_fallback_from?: string | null;
  /** С этого рабочего дня приход по умолчанию — отметки рабочей станции. */
  station_marks_from?: string | null;
  /** С какого рабочего дня источник прихода задаёт только должность (миграция 492). */
  role_marks_from?: string | null;
  same_department_rate_from?: string | null;
  experience_starts_on?: string | null;
  experience_policy_version?: number;
  historical_through?: string | null;
  account_id: string;
  venue_id: string;
  starts_on: string;
  quickresto_venue_id: number;
  tip_tolerance: number;
  tip_comments: string[];
  cashbox_accounts: Record<string, string>;
  salary_category_id: string | null;
  tip_category_id: string | null;
  /** Первый месяц официальных выплат (1-е число); null — выключено. */
  official_from?: string | null;
  official_pay_day?: number;
  official_bank_account_id?: string | null;
  enabled: boolean;
  benefits_mode: "review" | "disabled" | "active";
};
export type SourceDay = {
  business_date: string;
  state: string;
  error: string | null;
  synced_at: string | null;
  missing_shifts?: string[] | null;
};
export type LegacyPayment = {
  id: string;
  employee_id: string;
  month: string;
  occurred_at: string;
  amount: number;
  kind: "salary" | "advance";
  source_bank: string;
  state: "review" | "posted" | "ignored";
  payment_id: string | null;
};
export type PayAssignment = {
  id: string;
  employee_id: string;
  model_id: string;
  valid_from: string;
};
export type ScheduleReview = {
  id: string;
  shift_id: string;
  business_date: string;
  employee_id: string | null;
  snapshot: { starts_at: string; ends_at: string; user_id: string | null; payroll_employee_id?: string | null };
  decision?: "include" | "exclude" | null;
  reason: string;
};

export type ShiftAttendanceState = "missing" | "scheduled" | "included" | "excluded";
export type ShiftAttendanceSnapshot = {
  state: ShiftAttendanceState;
  shiftVersion?: number;
  reason?: string;
  /** Есть отметка прихода за день — Quick Resto или станции (имя историческое). */
  hasQuickResto?: boolean;
  crossBoundary?: boolean;
  /** Откуда отметка (или где её нет): подпись «Нет отметки в Quick Resto / на рабочей станции». */
  markSource?: "quickresto" | "workstation";
};
export type ShiftAttendanceMark = ShiftAttendanceSnapshot & {
  date: string;
  syncedAt: string | null;
  sourceState: string;
};
export type PayrollTransfer = {
  id: string;
  employee_id: string;
  from_month: string;
  to_month: string;
  amount: number;
  reason: string;
  state: "posted" | "cancelled";
  created_at: string;
};
export type PayrollData = {
  asOfDate?: string;
  experienceStartsOn?: string | null;
  /** С какого дня ведётся зарплатный учёт: раньше листать месяцы нечего (сотруднику настройки заведения не видны). */
  accountingStartsOn?: string | null;
  attendanceRules?: AttendanceRule[];
  /** Версии настройки должности «Отмечает приход» по сотрудникам (штатные с учётной записью). */
  roleMarkRules?: RoleMarkRule[];
  roles?: {id:string;name:string;department_id?:string|null}[];
  /** Подразделения заведения, участвующие в допродажах по правилам. */
  upsellDepartments?: string[];
  transfers: PayrollTransfer[];
  /** Ожидаемые официальные части по месяцам; уменьшают «К выплате». */
  officialExpected?: OfficialExpected[];
  /** Периоды официального оформления заведения (только у управляющего). */
  officialEmployments?: OfficialEmploymentSpan[];
  venueId: string;
  /** Название заведения — для шапки выгрузки ведомости. */
  venueName?: string | null;
  timezone: string;
  dayStartHour: number;
  scheduleReviews: ScheduleReview[];
  userId: string;
  permissions: string[];
  settings: PaySettings | null;
  employees: PayEmployee[];
  models: PayModel[];
  rules: PayRule[];
  assignments: PayAssignment[];
  salaryLinks: {
    payment_id: string;
    accrual_id: string;
    employee_id: string;
    amount: number;
  }[];
  legacyPayments: LegacyPayment[];
  plannedShifts: import("@/lib/schedule/types").Shift[];
  attendance: Attendance[];
  accruals: Accrual[];
  adjustments: Adjustment[];
  cashbox: Cashbox[];
  payments: Payment[];
  adeskSync?: AdeskSync[];
  allocations: Allocation[];
  sources: SourceDay[];
  banks: { id: string; name: string; legal_entity_id: string; type: "checking" | "debit_card" | "cash" | "fund" | "safe" }[];
  categories: { id: string; name: string }[];
  financeTransactions?: {
    id: string;
    date: string;
    amount: number;
    description: string | null;
    deleted_at: string | null;
    category_id: string | null;
    category_name: string;
  }[];
  staff: { user_id: string; name: string }[];
  events: {
    id: string;
    action: string;
    created_at: string;
    details: Record<string, unknown>;
  }[];
};
export const attendanceLabels: Record<Attendance["status"], string> = {
  confirmed: "Подтверждена",
  missing: "Нет отметки",
  deviation: "Отклонение",
  unplanned: "Без графика",
  open: "Не закрыта",
  unlinked: "Не связан сотрудник",
  ignored: "Не учитывать",
};
