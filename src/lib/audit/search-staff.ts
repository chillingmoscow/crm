"use server";

import { createClient } from "@/lib/supabase/server";
import { sortEmployees } from "@/lib/people/employee-order";

export interface AuditStaffOption {
  id: string;
  name: string;
  avatar_url: string | null;
  /** Работает сейчас хотя бы в одном заведении аккаунта; нужен только для порядка в списке. */
  active: boolean;
}

/** Глобальный поиск по сущностям, которые могут попасть в общий журнал.
 *  Резолвит подстроку `q` в массивы entity_id для всех типов:
 *    staff             — first_name / last_name ilike
 *    kb_page           — title ilike
 *    role              — name ilike (только account-scoped)
 *    invitation        — email ilike
 *    bank_account      — name ilike
 *    finance_category  — name ilike
 *    counterparty      — name / inn ilike
 *    transaction       — description ilike (либо public_id если q — число)
 *    venue             — name ilike
 *    legal_entity      — name / short_name / inn ilike
 *
 *  Если q пуст — все массивы пустые. RLS enforce'ит видимость только в
 *  активном аккаунте. Лимит 200 на тип — fence от рантайм-стоимости. */
export async function searchAuditEntities(q: string): Promise<{
  staffIds: string[];
  kbPageIds: string[];
  roleIds: string[];
  invitationIds: string[];
  transactionIds: string[];
  bankAccountIds: string[];
  financeCategoryIds: string[];
  counterpartyIds: string[];
  venueIds: string[];
  legalEntityIds: string[];
  payrollAdjustmentIds: string[];
  candidateIds: string[];
}> {
  const term = q.trim();
  if (term.length === 0) {
    return {
      staffIds: [], kbPageIds: [], roleIds: [], invitationIds: [],
      transactionIds: [], bankAccountIds: [], financeCategoryIds: [],
      counterpartyIds: [], venueIds: [], legalEntityIds: [], payrollAdjustmentIds: [], candidateIds: [],
    };
  }

  const supabase = await createClient();
  const pattern = `%${term.replace(/[%_]/g, (m) => `\\${m}`)}%`;
  const asInt = /^\d+$/.test(term) ? Number(term) : null;

  const [
    staffResult, kbResult, roleResult, invResult,
    bankResult, categoryResult, counterpartyResult, txResult,
    venueResult, legalEntityResult, payrollResult, candidateResult,
  ] = await Promise.all([
    supabase
      .from("profiles")
      .select("id")
      .or(`first_name.ilike.${pattern},last_name.ilike.${pattern}`)
      .limit(200),
    supabase.from("kb_pages").select("id").ilike("title", pattern).limit(200),
    supabase
      .from("roles")
      .select("id")
      .ilike("name", pattern)
      .not("venue_id", "is", null)
      .limit(200),
    supabase.from("invitations").select("id").ilike("email", pattern).limit(200),
    supabase.from("bank_accounts").select("id").ilike("name", pattern).limit(200),
    supabase.from("finance_categories").select("id").ilike("name", pattern).limit(200),
    supabase
      .from("counterparties")
      .select("id")
      .or(`name.ilike.${pattern},inn.ilike.${pattern}`)
      .limit(200),
    asInt !== null
      ? supabase
          .from("transactions")
          .select("id")
          .or(`description.ilike.${pattern},public_id.eq.${asInt}`)
          .limit(200)
      : supabase
          .from("transactions")
          .select("id")
          .ilike("description", pattern)
          .limit(200),
    supabase.from("venues").select("id").ilike("name", pattern).limit(200),
    supabase
      .from("legal_entities")
      .select("id")
      .or(`name.ilike.${pattern},short_name.ilike.${pattern},inn.ilike.${pattern}`)
      .limit(200),
    supabase.from("audit_logs").select("entity_id")
      .in("entity_type", ["payroll_adjustment", "payroll_transfer", "payroll_automation_person", "payroll_uniform", "payroll_employee", "payroll_bonus_operation", "payroll_official_employment"])
      .or(`details->>employee_name.ilike.${pattern},details->>reason.ilike.${pattern}`)
      .limit(200),
    supabase.from("audit_logs").select("entity_id").eq("entity_type","candidate").ilike("details->>name",pattern).limit(200),
  ]);

  return {
    candidateIds: [...new Set((candidateResult.data ?? []).flatMap(r => r.entity_id ? [r.entity_id] : []))],
    staffIds:           (staffResult.data ?? []).map((r) => r.id as string),
    kbPageIds:          (kbResult.data ?? []).map((r) => r.id as string),
    roleIds:            (roleResult.data ?? []).map((r) => r.id as string),
    invitationIds:      (invResult.data ?? []).map((r) => r.id as string),
    bankAccountIds:     (bankResult.data ?? []).map((r) => r.id as string),
    financeCategoryIds: (categoryResult.data ?? []).map((r) => r.id as string),
    counterpartyIds:    (counterpartyResult.data ?? []).map((r) => r.id as string),
    transactionIds:     (txResult.data ?? []).map((r) => r.id as string),
    venueIds:           (venueResult.data ?? []).map((r) => r.id as string),
    legalEntityIds:     (legalEntityResult.data ?? []).map((r) => r.id as string),
    payrollAdjustmentIds: [...new Set((payrollResult.data ?? []).flatMap((r) => r.entity_id ? [r.entity_id] : []))],
  };
}

/** Список сотрудников активного аккаунта для выпадашки фильтра.
 *  Источник — `user_venue_roles` в venues текущего аккаунта (через
 *  RLS). Включает активных и уволенных — журнал может показывать
 *  события и тех, кто уже не работает.
 *
 *  Возвращает список без дубликатов (один юзер может иметь несколько
 *  UVR-строк в разных venue): сначала действующие, потом бывшие, внутри
 *  каждой группы — по алфавиту. */
export async function listAccountStaff(): Promise<AuditStaffOption[]> {
  const supabase = await createClient();
  const { data: accountId } = await supabase.rpc("get_active_account_id");
  if (!accountId) return [];

  // venues этого аккаунта — для фильтра по venue_id в UVR.
  const { data: venueRows } = await supabase
    .from("venues")
    .select("id")
    .eq("account_id", accountId as string);
  const venueIds = (venueRows ?? []).map((v) => v.id as string);
  if (venueIds.length === 0) return [];

  // Шаг 1: все user_id с UVR в любом venue этого аккаунта.
  const { data: uvrRows, error: uvrError } = await supabase
    .from("user_venue_roles")
    .select("user_id, status, fired_at")
    .in("venue_id", venueIds);
  if (uvrError || !uvrRows || uvrRows.length === 0) return [];

  const userIds = Array.from(
    new Set(uvrRows.map((r) => r.user_id as string)),
  );
  const activeIds = new Set(
    uvrRows.filter((r) => r.status === "active" && !r.fired_at).map((r) => r.user_id as string),
  );

  // Шаг 2: подтянуть профили этих user_id одним батчем.
  const { data: profileRows, error: profilesError } = await supabase
    .from("profiles")
    .select("id, first_name, last_name, avatar_url")
    .in("id", userIds);
  if (profilesError || !profileRows) return [];

  const options = profileRows
    .map((p) => {
      const name =
        [p.first_name as string | null, p.last_name as string | null]
          .filter(Boolean)
          .join(" ")
          .trim() || "Без имени";
      return {
        id: p.id as string,
        name,
        avatar_url: (p.avatar_url as string | null) ?? null,
        active: activeIds.has(p.id as string),
      };
    });
  return sortEmployees(options);
}
