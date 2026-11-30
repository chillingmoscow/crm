import "server-only";
import { randomInt } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb, type LooseDb } from "@/lib/supabase/loose";
import {
  getConnection,
  withBackOfficeSession,
} from "@/app/(dashboard)/inventory/actions-shared";
import { callQuickRestoBackOfficeData } from "@/lib/integrations/quickresto/client";
import { pickFreePin } from "./pin";

// Занятые ПИНы читает только сервер: чужие ПИНы в браузер не уходят, клиент получает
// один свободный.

/**
 * ПИНы, занятые в заведении: действующие сотрудники (ПИН кассы в заведении) и действующие
 * подменные (ПИН, выданный для Quick Resto). Тот же круг, что проверяют триггеры 467.
 */
export async function venueTakenPins(venueId: string, db: LooseDb = asLooseDb(createAdminClient())) {
  const [staff, casual] = await Promise.all([
    db
      .from<{ terminal_pin: string | null }[]>("user_venue_roles")
      .select("terminal_pin")
      .eq("venue_id", venueId)
      .eq("status", "active")
      .is("fired_at", null)
      .not("terminal_pin", "is", null),
    db
      .from<{ quickresto_pin: string | null }[]>("payroll_employees")
      .select("quickresto_pin")
      .eq("venue_id", venueId)
      .eq("casual", true)
      .eq("active", true)
      .not("quickresto_pin", "is", null),
  ]);
  if (staff.error) throw new Error(staff.error.message);
  if (casual.error) throw new Error(casual.error.message);
  return new Set([
    ...(staff.data ?? []).flatMap((r) => (r.terminal_pin ? [r.terminal_pin] : [])),
    ...(casual.data ?? []).flatMap((r) => (r.quickresto_pin ? [r.quickresto_pin] : [])),
  ]);
}

/**
 * ПИНы сотрудников кассы Quick Resto аккаунта (вместе с удалёнными). Quick Resto не
 * подключён — пустой набор.
 */
export async function quickRestoTakenPins(accountId: string): Promise<Set<string>> {
  const connection = await getConnection(accountId);
  if (!connection) return new Set();
  const admin = asLooseDb(createAdminClient());
  const pins = new Set<string>();
  for (let start = 0; start < 20000; start += 200) {
    const r = await withBackOfficeSession({
      connection,
      admin,
      run: (authorization) =>
        callQuickRestoBackOfficeData<Record<string, unknown>>({
          layerName: connection.login,
          baseUrl: connection.backoffice_base_url,
          authorization,
          path: "personnel.employee/select",
          query: { showDeleted: "true", start, count: 200 },
        }),
    });
    if (!Array.isArray(r.ds)) throw new Error("Quick Resto вернул неполный список сотрудников");
    const page = r.ds.map((x) => (x && typeof x === "object" ? (x as { object?: { pin?: unknown } }).object : null));
    for (const e of page) if (e?.pin !== undefined && e.pin !== null) pins.add(String(e.pin));
    const total = Number((r.utilityData as { totalCount?: unknown } | undefined)?.totalCount);
    if (Number.isFinite(total) && total >= 0 && start + page.length >= total) return pins;
    if (page.length < 200) {
      if (Number.isFinite(total) && total > start + page.length)
        throw new Error("Quick Resto вернул неполный список сотрудников");
      return pins;
    }
  }
  throw new Error("Слишком большой список сотрудников Quick Resto");
}

/** Случайный ПИН, свободный в `taken`: криптостойкий источник случайности. */
export function pickFreePinSecure(taken: ReadonlySet<string>) {
  return pickFreePin(taken, () => randomInt(0, 1_000_000) / 1_000_000);
}
