"use server";

import { ACT_KINDS, ACT_PERMISSIONS } from "@/lib/stock/acts/form";
import { NO_PENDING_ACTS, readPendingActs, type PendingActCounts } from "@/lib/stock/acts/pending";
import { asLooseDb } from "@/lib/supabase/loose";
import { createClient, getCachedPermissions } from "@/lib/supabase/server";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Сколько актов каждого вида ждут проведения — бейджи пунктов «Акты списаний», «Акты
 * приготовлений» и «Акты переработки». Число — только у того, кто этот вид проводит, и то же,
 * что в плашке раздела и на главной. Заведение передаёт вызывающий, чужое режет RLS.
 */
export async function countPendingActs(venueId: string | null): Promise<PendingActCounts> {
  if (typeof venueId !== "string" || !UUID.test(venueId)) return NO_PENDING_ACTS;
  const perms = await getCachedPermissions();
  const kinds = ACT_KINDS.filter((kind) => perms.includes(ACT_PERMISSIONS[kind].post));
  if (kinds.length === 0) return NO_PENDING_ACTS;
  const db = asLooseDb(await createClient());
  const counts = await Promise.all(
    kinds.map(async (kind) => {
      try {
        return [kind, (await readPendingActs(db, venueId, kind)).count] as const;
      } catch (error) {
        console.error(`[stock-acts] countPendingActs ${kind}:`, error instanceof Error ? error.message : error);
        return [kind, 0] as const;
      }
    }),
  );
  return { ...NO_PENDING_ACTS, ...Object.fromEntries(counts) };
}
