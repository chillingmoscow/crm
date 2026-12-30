"use server";
import { revalidatePath } from "next/cache";
import { actionResult } from "@/lib/actions/result";
import { readAdeskIfOwner, readAdeskPage } from "@/lib/integrations/adesk/data";
import { readMapping, saveMapping, saveMappingSchema, type SaveMapping } from "@/lib/integrations/adesk/links";
import { runAdeskMirrorStep } from "@/lib/integrations/adesk/sync";
import { ownerScope } from "@/lib/integrations/banks/data";
import { integrationInput } from "@/lib/integrations/settings";
import { writeAuditEvent } from "@/lib/audit/write";

export type AdeskRefresh = { outcome: "matched" | "different" | "reading" | "busy" | "moving"; error?: string };

/** «Обновить сейчас»: тот же проход, что по расписанию. Только владелец. */
async function refreshImpl(): Promise<AdeskRefresh> {
  const s = await ownerScope();
  if (!s) throw new Error("Копия Adesk доступна только владельцу организации");
  if (!process.env.ADESK_API_TOKEN) throw new Error("На сервере нет ключа Adesk. Обратитесь к администратору");
  const r = await runAdeskMirrorStep({ accountId: s.accountId, force: true });
  revalidatePath("/settings/integrations", "layout");
  if (r.error) return { outcome: "reading", error: r.error };
  // Adesk просил подождать — кнопка эту паузу не обходит, показываем причину.
  if (r.idle) return { outcome: "busy", error: (await readAdeskIfOwner())?.last_error ?? undefined };
  if (!r.done) return { outcome: "reading" };
  return { outcome: r.matched === null || r.matched === undefined ? "moving" : r.matched ? "matched" : "different" };
}
export async function refreshAdesk() {
  return actionResult(refreshImpl, "Не удалось обновить данные Adesk");
}

export async function readAdesk() {
  return actionResult(readAdeskPage, "Не удалось прочитать данные Adesk");
}

export async function readAdeskMapping() {
  return actionResult(readMapping, "Не удалось прочитать соответствие с Adesk");
}

async function saveMappingImpl(input: unknown) {
  const s = await ownerScope();
  if (!s) throw new Error("Соответствие с Adesk меняет только владелец организации");
  const clean = integrationInput(saveMappingSchema, input) as SaveMapping;
  const result = await saveMapping(s, clean);
  await writeAuditEvent({
    accountId: s.accountId, userId: s.user.id, actionCode: "integration.updated", entityType: "integration", entityId: null,
    details: { provider: "adesk", action: "links_saved", kind: clean.kind, linked: result.linked, created: result.created },
  });
  revalidatePath("/finance", "layout");
  revalidatePath("/settings/integrations", "layout");
  return result;
}
export async function saveAdeskMapping(input: SaveMapping) {
  return actionResult(() => saveMappingImpl(input), "Не удалось сохранить соответствие");
}
