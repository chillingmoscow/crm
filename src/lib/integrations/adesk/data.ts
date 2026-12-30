import "server-only";
import { ownerScope } from "@/lib/integrations/banks/data";
import { checked } from "@/lib/integrations/settings";
import { adeskHealth, type AdeskHealth } from "./health";
import { readMapping } from "./links";
import type { AdeskAccountRow, AdeskMirror, AdeskMonthRow } from "./types";

const VIEW = "account_id,enabled,full_next,full_read_at,last_synced_at,matched_at,adesk_total,our_total,problem_since,last_error,error_kind,failing_since,created_at";

export type AdeskMirrorView = AdeskMirror & { health: AdeskHealth };

/** null — не владелец или копия не включена: ни карточки, ни экрана нет. */
export async function readAdeskIfOwner(): Promise<AdeskMirrorView | null> {
  const s = await ownerScope();
  if (!s) return null;
  const row = checked(await s.db.from<AdeskMirror>("adesk_mirrors").select(VIEW).eq("account_id", s.accountId).maybeSingle());
  return row ? { ...row, health: adeskHealth(row, new Date()) } : null;
}

export async function readAdeskPage() {
  const [s, mirror] = await Promise.all([ownerScope(), readAdeskIfOwner()]);
  if (!s || !mirror) return null;
  const [accounts, months, mapping] = await Promise.all([
    s.db.from<AdeskAccountRow[]>("adesk_accounts").select("adesk_id,name,currency,closed,amount,our_amount").eq("account_id", s.accountId).is("removed_at", null).order("name"),
    s.db.rpc("adesk_mirror_months", { p_account: s.accountId }),
    // Число для ссылки. Его сбой не должен закрывать экран копии.
    readMapping().catch((e) => { console.error("[adesk] соответствие:", e instanceof Error ? e.message : "сбой"); return null; }),
  ]);
  return { mirror, accounts: checked(accounts) ?? [], months: (checked(months) as AdeskMonthRow[] | null) ?? [], unlinked: mapping?.rows.filter((r) => !r.linked).length ?? null };
}
export type AdeskPageData = NonNullable<Awaited<ReturnType<typeof readAdeskPage>>>;
