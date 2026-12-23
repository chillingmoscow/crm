/**
 * Права быстрых действий палитры ⌘K. Действие ведёт на страницу раздела
 * с параметром (`?create=1` и т.п.), поэтому должно проверять те же права,
 * что и сама страница: право на просмотр раздела (иначе страница уводит на
 * /dashboard) И право на создание, при котором страница открывает панель.
 * Роль может иметь право создания без права просмотра — права задаются по
 * каждому коду отдельно.
 *
 * Меняете проверку на странице — поправьте и здесь.
 */
export const PALETTE_ACTION_PERMISSIONS = {
  // schedule/page.tsx пускает любого сотрудника; панель — по shift_create.
  shift: ["schedule.shift_create"],
  // finance/transactions/page.tsx + permissions.create.
  transaction: ["finance.view_transactions", "finance.create_transaction"],
  // Раздел — по view_guests; создание — canManage из crm_guest_list
  // (manage_guests и view_guest_details, миграция 292).
  guest: ["crm.view_guests", "crm.manage_guests", "crm.view_guest_details"],
  // crm/hall/page.tsx: view_reservations; панель брони — canManage из crm_hall_day.
  reservation: ["crm.view_reservations", "crm.manage_reservations"],
  // documents/writeoffs, documents/cooking, documents/processing и documents/supplies: раздел и форма открыты тому, кто оформляет акты.
  writeoff: ["stock.create_acts"],
  cooking: ["stock.create_cooking"],
  processing: ["stock.create_processing"],
  supply: ["stock.create_supplies"],
  // people/staff/page.tsx: view_staff, панель — canInvite.
  casual: ["people.view_staff", "people.invite_staff"],
  counterparty: ["finance.view_counterparties", "finance.manage_counterparties"],
  account: ["finance.view_bank_accounts", "finance.manage_bank_accounts"],
  legalEntity: ["org.view_legal_entities", "org.manage_legal_entities"],
  kbSearch: ["kb.view_pages"],
  // people/payroll/(list)/page.tsx пускает с payroll.view; формы — по can("pay") и can("review").
  payrollPayment: ["payroll.view", "payroll.pay"],
  payrollEntry: ["payroll.view", "payroll.review"],
} as const satisfies Record<string, readonly string[]>;

export type PaletteAction = keyof typeof PALETTE_ACTION_PERMISSIONS;

export function paletteActionAllowed(
  action: PaletteAction,
  perms: ReadonlySet<string>,
): boolean {
  return PALETTE_ACTION_PERMISSIONS[action].every((code) => perms.has(code));
}
