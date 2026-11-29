import "server-only";

import { decryptSecret } from "@/lib/integrations/crypto";
import { readTableScheme } from "@/lib/integrations/quickresto/client";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import { quickRestoTablesOf, type QuickRestoTableOption } from "./quickresto-tables-parse";

export type QuickRestoTablesResult =
  | { tables: QuickRestoTableOption[]; reason: null }
  | { tables: null; reason: string };

/**
 * Столы схемы Quick Resto, из которой импортировано заведение. Вызывающий сам
 * проверяет право на заведение: здесь — admin-клиент (подключение и ключи).
 */
export async function readVenueQuickRestoTables(accountId: string, venueId: string): Promise<QuickRestoTablesResult> {
  const db = asLooseDb(createAdminClient());
  const [{ data: link }, { data: c }] = await Promise.all([
    db.from<{ external_id: string }>("external_entity_links")
      .select("external_id")
      .eq("account_id", accountId).eq("provider", "quickresto").eq("entity_type", "venue").eq("local_id", venueId)
      .maybeSingle(),
    db.from<{ login: string; password_encrypted: string; password_iv: string; password_tag: string }>("integration_connections")
      .select("login, password_encrypted, password_iv, password_tag")
      .eq("account_id", accountId).eq("provider", "quickresto")
      .maybeSingle(),
  ]);
  const schemeId = Number(link?.external_id);
  if (!link || !Number.isSafeInteger(schemeId) || schemeId <= 0) {
    return { tables: null, reason: "Заведение не связано с Quick Resto" };
  }
  if (!c) return { tables: null, reason: "Quick Resto не подключён" };
  try {
    const password = decryptSecret({ encrypted: c.password_encrypted, iv: c.password_iv, tag: c.password_tag });
    const scheme = await readTableScheme({ layerName: c.login, login: c.login, password, objectId: schemeId });
    return { tables: quickRestoTablesOf(scheme), reason: null };
  } catch {
    return { tables: null, reason: "Не удалось получить столы из Quick Resto" };
  }
}
