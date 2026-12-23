/**
 * Переработка проводится без ответственного: сохранение помечает акт (`auto_post_by`), и он
 * проводится, как только дойдёт до Quick Resto, — сразу после ответа формы, а если работу
 * прервали, шагом общего тика (`reconcile.ts`). Отмена проведения снимает метку в базе:
 * такой акт ждёт человека, сам он больше не проводится.
 *
 * Без импортов из `@/...`: node:test импортирует файл напрямую.
 */
import { postStockAct, type PostDeps, type PostResult } from "./post.ts";
import { loadScopedAct, sendStockAct, type SendResult } from "./send.ts";

/** Провести помеченный акт. null — проводить нечего. `deps.commands` — серверные (533). */
export async function autopostStockAct(deps: PostDeps, actId: string): Promise<PostResult | null> {
  const act = await loadScopedAct(deps, actId);
  if (!act?.autoPost || act.kind !== "processing") return null;
  const synced = act.qrSyncedRevision !== null && act.qrSyncedRevision >= act.revision;
  if (act.status !== "posting" && !(act.status === "pending" && synced)) return null;
  return postStockAct(deps, actId, act.revision);
}

/** Отправить акт и, если он помечен, сразу провести. */
export async function sendAndPostStockAct(
  deps: PostDeps,
  actId: string,
): Promise<{ sent: SendResult; posted: PostResult | null }> {
  const sent = await sendStockAct(deps, actId);
  return { sent, posted: sent.status === "pending" ? await autopostStockAct(deps, actId) : null };
}
