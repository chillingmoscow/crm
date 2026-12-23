import "server-only";

import { z } from "zod";

import { getHomeContext } from "@/lib/home/context";
import { asLooseDb } from "@/lib/supabase/loose";
import { createClient, getCachedActiveAccountId, getCachedPermissions, getCachedUser } from "@/lib/supabase/server";
import { ACT_KINDS, ACT_PERMISSIONS, type ActKind } from "./form";

/** Кто и где действует с актами: человек, аккаунт, заведение сессии и права в нём. */
export async function actScope(venueId?: string) {
  const [client, user, accountId, permissions] = await Promise.all([
    createClient(),
    getCachedUser(),
    getCachedActiveAccountId(),
    getCachedPermissions(),
  ]);
  const db = asLooseDb(client);
  const venue = await db.rpc("get_active_venue_id");
  if (!user || !accountId || venue.error || !venue.data) throw new Error("Нет доступа к актам");
  if (venueId !== undefined && venue.data !== z.string().uuid().parse(venueId))
    throw new Error("Заведение изменилось. Обновите страницу");
  return { db, user, accountId, permissions, venueId: String(venue.data) };
}
export type ActScope = Awaited<ReturnType<typeof actScope>>;

export const venueTimezone = async () => (await getHomeContext())?.timezone ?? "Europe/Moscow";

/** Право оформлять и проводить акты вида; без вида — хоть какого-нибудь. */
export const canCreate = (s: ActScope, kind?: ActKind) =>
  (kind ? [kind] : ACT_KINDS).some((k) => s.permissions.includes(ACT_PERMISSIONS[k].create));
export const canPost = (s: ActScope, kind?: ActKind) =>
  (kind ? [kind] : ACT_KINDS).some((k) => s.permissions.includes(ACT_PERMISSIONS[k].post));
