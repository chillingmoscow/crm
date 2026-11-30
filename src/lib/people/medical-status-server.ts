import "server-only";

import { createClient } from "@/lib/supabase/server";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import { asLooseDb } from "@/lib/supabase/loose";

/**
 * Медкнижка сотрудника для отметки в списке «Сотрудники» — из того же
 * источника, что и блок «Медкнижка» в карточке (зарплатная карточка
 * заведения), а не из старого поля профиля.
 */
export type StaffMedicalStatus = {
  required: boolean | null;
  state: "unknown" | "missing" | "present";
  validUntil: string | null;
};

type Row = {
  local_user_id: string | null;
  active: boolean;
  payroll_automation_people:
    | { medical_required: boolean | null; medical_state: StaffMedicalStatus["state"]; valid_until: string | null }
    | { medical_required: boolean | null; medical_state: StaffMedicalStatus["state"]; valid_until: string | null }[]
    | null;
};

/**
 * Состояние медкнижки по пользователям заведения. Читается клиентом
 * пользователя: те же правила доступа базы, что у блока «Медкнижка» в
 * карточке (состояние видно с правом настройки зарплаты). Без доступа ответ
 * пустой, и отметка строится по сроку из профиля, как раньше.
 * Пользователь без зарплатной карточки в ответ не попадает — у него в карточке
 * простой блок «Номер / Действует до», и отметка строится по нему.
 */
export async function loadStaffMedicalStatuses(
  accountId: string,
  venueId: string,
): Promise<Record<string, StaffMedicalStatus>> {
  // Зарплатных таблиц нет в сгенерированных типах — запрос без схемы.
  const db = asLooseDb(await createClient());
  const rows = await fetchAllRows<Row>(() =>
    db
      .from<Row[]>("payroll_employees")
      .select(
        "local_user_id, active, payroll_automation_people(medical_required, medical_state, valid_until)",
      )
      .eq("account_id", accountId)
      .eq("venue_id", venueId)
      .not("local_user_id", "is", null),
  );
  const result: Record<string, StaffMedicalStatus> = {};
  for (const row of rows) {
    if (!row.local_user_id) continue;
    const person = Array.isArray(row.payroll_automation_people)
      ? row.payroll_automation_people[0]
      : row.payroll_automation_people;
    // Строки состояния нет (или она закрыта правами) — отметка по сроку профиля.
    if (!person) continue;
    const status: StaffMedicalStatus = {
      required: person.medical_required,
      state: person.medical_state,
      validUntil: person.valid_until,
    };
    // Активная карточка важнее архивной того же человека.
    if (!result[row.local_user_id] || row.active) result[row.local_user_id] = status;
  }
  return result;
}
