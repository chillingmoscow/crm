import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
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
 * Состояние медкнижки по пользователям заведения. Читается сервисным ключом:
 * вызывать только после проверки права видеть сведения сотрудников.
 * Пользователь без зарплатной карточки в ответ не попадает — у него в карточке
 * простой блок «Номер / Действует до», и отметка строится по нему.
 */
export async function loadStaffMedicalStatuses(
  venueId: string,
): Promise<Record<string, StaffMedicalStatus>> {
  // Зарплатных таблиц нет в сгенерированных типах — запрос без схемы.
  const db = asLooseDb(createAdminClient());
  const rows = await fetchAllRows<Row>(() =>
    db
      .from<Row[]>("payroll_employees")
      .select(
        "local_user_id, active, payroll_automation_people(medical_required, medical_state, valid_until)",
      )
      .eq("venue_id", venueId)
      .not("local_user_id", "is", null),
  );
  const result: Record<string, StaffMedicalStatus> = {};
  for (const row of rows) {
    if (!row.local_user_id) continue;
    const person = Array.isArray(row.payroll_automation_people)
      ? row.payroll_automation_people[0]
      : row.payroll_automation_people;
    const status: StaffMedicalStatus = {
      required: person?.medical_required ?? null,
      state: person?.medical_state ?? "unknown",
      validUntil: person?.valid_until ?? null,
    };
    // Активная карточка важнее архивной того же человека.
    if (!result[row.local_user_id] || row.active) result[row.local_user_id] = status;
  }
  return result;
}
