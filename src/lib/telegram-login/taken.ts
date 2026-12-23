import { chunk, fetchAllRows } from "../supabase/fetch-all.ts";
import type { LooseDb } from "../supabase/loose.ts";

const digits = (value: string | null) => (value ?? "").replace(/\D/g, "");

/**
 * У кого в организациях записаны эти Telegram ID: действующие сотрудники и
 * владельцы, действующие подменные и подменные с незавершённым увольнением.
 * Уволенные не считаются. Карточка подменного, переведённого в штат, уже не
 * подменная (`casual = false`), поэтому сам себе человек не мешает.
 */
export async function telegramHolders(
  db: LooseDb,
  accountIds: string[],
  telegramIds: string[],
): Promise<Map<string, string[]>> {
  const holders = new Map<string, string[]>(telegramIds.map((id) => [id, []]));
  const add = (telegramId: string | null, person: string) => holders.get(digits(telegramId))?.push(person);

  const [owners, members, contacts] = await Promise.all([
    db.from<{ owner_id: string | null }[]>("accounts").select("owner_id").in("id", accountIds),
    fetchAllRows(() =>
      db
        .from<{ user_id: string }[]>("user_venue_roles")
        .select("id,user_id,venues!inner(account_id)")
        .eq("status", "active")
        .is("venues.archived_at", null)
        .in("venues.account_id", accountIds),
    ),
    db
      .from<{ employee_id: string; telegram_id: string | null }[]>("payroll_casual_contacts")
      .select("employee_id,telegram_id")
      .in("account_id", accountIds)
      .in("telegram_id", telegramIds),
  ]);
  if (owners.error ?? contacts.error) throw new Error((owners.error ?? contacts.error)!.message);

  const people = [
    ...new Set([...(owners.data ?? []).map((a) => a.owner_id), ...members.map((m) => m.user_id)].filter((id) => id !== null)),
  ];
  const profiles = await Promise.all(
    chunk(people, 100).map((ids) =>
      db.from<{ id: string; telegram_id: string | null }[]>("profiles").select("id,telegram_id").in("id", ids),
    ),
  );
  for (const page of profiles) {
    if (page.error) throw new Error(page.error.message);
    for (const p of page.data ?? []) add(p.telegram_id, p.id);
  }

  const casualIds = (contacts.data ?? []).map((c) => c.employee_id);
  if (casualIds.length) {
    const [employees, dismissals] = await Promise.all([
      db
        .from<{ id: string; active: boolean }[]>("payroll_employees")
        .select("id,active")
        .in("id", casualIds)
        .eq("casual", true),
      db
        .from<{ employee_id: string }[]>("payroll_casual_dismissals")
        .select("employee_id")
        .in("employee_id", casualIds)
        .neq("state", "complete"),
    ]);
    if (employees.error ?? dismissals.error) throw new Error((employees.error ?? dismissals.error)!.message);
    const leaving = new Set((dismissals.data ?? []).map((d) => d.employee_id));
    const working = new Set((employees.data ?? []).filter((e) => e.active || leaving.has(e.id)).map((e) => e.id));
    for (const c of contacts.data ?? []) if (working.has(c.employee_id)) add(c.telegram_id, c.employee_id);
  }
  return holders;
}
