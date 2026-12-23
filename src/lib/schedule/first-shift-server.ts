import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import { firstShiftIds, newcomerIds, type PublishedShift } from "./first-shift";

/**
 * Первые смены людей в заведении сегодня и позже (`firstShiftIds`).
 *
 * Дату трудоустройства и чужую историю смен сотрудник не видит, поэтому читает
 * служебный клиент, а наружу уходят только id смен: ни дат, ни истории.
 * Заведение, аккаунт и список людей вызывающий берёт из уже проверенных данных
 * своего экрана. Отметка необязательна: сбой пишем в лог, экран остаётся целым.
 */
export async function loadFirstShiftIds({ accountId, venueId, userIds, today, timezone }: {
  accountId: string;
  venueId: string;
  /** Чьи смены видны на экране сегодня и позже. */
  userIds: string[];
  today: string;
  timezone: string;
}): Promise<string[]> {
  if (!userIds.length) return [];
  try {
    const db = asLooseDb(createAdminClient());
    const details = await db
      .from<{ user_id: string; employment_date: string | null }[]>("staff_account_details")
      .select("user_id,employment_date")
      .eq("account_id", accountId)
      .in("user_id", [...new Set(userIds)]);
    if (details.error) throw new Error(details.error.message);
    const employment = new Map((details.data ?? []).map((row) => [row.user_id, row.employment_date]));
    const people = newcomerIds(employment, today);
    if (!people.length) return [];

    // До приёма в штат человек мог выходить подменным — такие смены тоже считаются.
    const casual = await db
      .from<{ id: string; local_user_id: string }[]>("payroll_employees")
      .select("id,local_user_id")
      .eq("venue_id", venueId)
      .in("local_user_id", people);
    if (casual.error) throw new Error(casual.error.message);
    const personByCasual = new Map((casual.data ?? []).map((row) => [row.id, row.local_user_id]));

    type Row = { id: string; user_id: string | null; payroll_employee_id: string | null; starts_at: string };
    const history = (column: "user_id" | "payroll_employee_id", ids: string[]) =>
      ids.length
        ? fetchAllRows<Row>(() =>
            db
              .from<Row[]>("schedule_shifts")
              .select("id,user_id,payroll_employee_id,starts_at")
              .eq("venue_id", venueId)
              .eq("published", true)
              .in(column, ids),
          )
        : Promise.resolve<Row[]>([]);
    const rows = (await Promise.all([history("user_id", people), history("payroll_employee_id", [...personByCasual.keys()])])).flat();
    const shifts = rows.flatMap((row): PublishedShift[] => {
      const personId = row.user_id ?? personByCasual.get(row.payroll_employee_id ?? "");
      return personId ? [{ id: row.id, personId, startsAt: row.starts_at }] : [];
    });
    return firstShiftIds({ shifts, employment, today, timezone });
  } catch (error) {
    console.error("[schedule] first shifts:", error instanceof Error ? error.message : error);
    return [];
  }
}
