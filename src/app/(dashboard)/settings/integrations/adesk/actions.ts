"use server";
import { revalidatePath } from "next/cache";
import { actionResult } from "@/lib/actions/result";
import { readAdeskPage } from "@/lib/integrations/adesk/data";
import { runAdeskMirrorStep } from "@/lib/integrations/adesk/sync";
import { bankOwnerScope } from "@/lib/integrations/banks/data";

export type AdeskRefresh = { outcome: "matched" | "different" | "reading" | "busy" | "moving"; error?: string };

/** «Обновить сейчас»: тот же проход, что по расписанию. Только владелец. */
async function refreshImpl(): Promise<AdeskRefresh> {
  const s = await bankOwnerScope();
  const r = await runAdeskMirrorStep({ accountId: s.accountId, force: true });
  revalidatePath("/settings/integrations", "layout");
  if (r.error) return { outcome: "reading", error: r.error };
  if (r.idle) return { outcome: "busy" };
  if (!r.done) return { outcome: "reading" };
  return { outcome: r.matched === null || r.matched === undefined ? "moving" : r.matched ? "matched" : "different" };
}
export async function refreshAdesk() {
  return actionResult(refreshImpl, "Не удалось обновить данные Adesk");
}

export async function readAdesk() {
  return actionResult(readAdeskPage, "Не удалось прочитать данные Adesk");
}
