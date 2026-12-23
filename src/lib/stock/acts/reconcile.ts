/**
 * Фоновая сверка актов заведения с Quick Resto — шаг тика `/api/cron/sales-shifts`.
 * Все виды сверяются одинаково, каждый — через порт своего вида.
 *
 *  - «Ждёт проведения» / «Проводится» старше 2 минут: документы проведены прямо в Quick
 *    Resto — акт «Проведён» (журнал от «Системы»), удалены — «Удалён», удалена часть —
 *    недостающее досылается. Пока правка не записана в Quick Resto, «все документы удалены»
 *    не значит «акт удалён»: правка сама удаляет старый черновик перед созданием нового, и
 *    прерванная правка оставляет именно такую картину — акт досылается. Проверка одного акта — не чаще раза в 5 минут (в памяти
 *    процесса): ждущих проведения актов может быть много, а тик — каждую минуту.
 *  - Досылка: «сохранён» (отправка не записалась) и неотправленная правка — через 2 минуты,
 *    «Не отправлен» / «проверить» — не чаще раза в 10 минут (по `updated_at`, его двигает
 *    каждая попытка).
 *  - Переработка с меткой `auto_post_by` проводится здесь, если форма не успела: дошедшая до
 *    Quick Resto — через 2 минуты, прерванное проведение — раз в 10 минут.
 *  - Удалённые и отклонённые акты с неубранными черновиками — повтор удаления раз в 10 минут.
 *  - «Проведён» с ошибкой (отмена проведения прошла не по всем документам) — статус
 *    доводится до Quick Resto.
 * После «Удалён» и «Ждёт проведения» из Quick Resto обновляется журнал «Списаний».
 *
 * Без импортов из `@/...`: node:test импортирует файл напрямую.
 */
import { autopostStockAct } from "./autopost.ts";
import { loadScopedAct, portForAct, removeStockActDrafts, sendStockAct } from "./send.ts";
import {
  refreshJournalQuietly,
  withActLock,
  type ActCommands,
  type ActFollowUp,
  type ActScope,
  type QrPort,
  type ReconcileActBrief,
  type ReconcileStore,
  type StockActKind,
} from "./ports.ts";

/** `scope` — заведение, которое сверяется, и аккаунт его подключения Quick Resto. */
export type ReconcileDeps = {
  db: ReconcileStore;
  portFor: (kind: StockActKind) => QrPort;
  now: () => number;
  scope: ActScope;
  /** Мс: после этого момента новые акты не начинаются (дедлайн тика). */
  deadline?: number;
  followUp?: ActFollowUp;
  /** Серверные команды проведения для актов, которые проводятся сами. */
  autopost?: ActCommands;
};

export type ReconcileSummary = {
  checked: number;
  posted: number;
  /** «Проведён» с незавершённой отменой, а в Quick Resto проведение снято — «Ждёт проведения». */
  unposted: number;
  deleted: number;
  sent: number;
  sendFailed: number;
  removed: number;
  errors: number;
  deferred: number;
};

/**
 * Бюджет шага тика — от начала самого шага: он идёт в `after()`, уже после ответа тика,
 * который сам может занять почти минуту. Наложение на следующий тик безопасно: операции
 * над одним актом идут по очереди (`withActLock`).
 */
export const STOCK_ACTS_STEP_BUDGET_MS = 20_000;

/** После этого момента шаг не начинает новый акт. */
export function stockActsStepDeadline(stepStartedAt: number): number {
  return stepStartedAt + STOCK_ACTS_STEP_BUDGET_MS;
}

const STATE_CHECK_AGE_MS = 2 * 60_000;
const STATE_CHECK_EVERY_MS = 5 * 60_000;
const SEND_AGE_MS = 2 * 60_000;
const RETRY_MS = 10 * 60_000;

function lastStateChecks(): Map<string, number> {
  const root = globalThis as typeof globalThis & { __sheerlyStockActChecks?: Map<string, number> };
  root.__sheerlyStockActChecks ??= new Map();
  return root.__sheerlyStockActChecks;
}

function stateCheckDue(actId: string, now: number): boolean {
  const checks = lastStateChecks();
  const last = checks.get(actId);
  if (last !== undefined && now - last < STATE_CHECK_EVERY_MS) return false;
  checks.set(actId, now);
  // Память не растёт без конца: старые отметки не нужны.
  if (checks.size > 5000) {
    for (const [id, at] of checks) if (now - at >= STATE_CHECK_EVERY_MS) checks.delete(id);
  }
  return true;
}

/** Состояние документов акта в Quick Resto: final — акт закрыт, resend — нужно дослать. */
async function checkQrState(deps: ReconcileDeps, actId: string, summary: ReconcileSummary) {
  return withActLock(actId, async (): Promise<"none" | "final" | "resend"> => {
    const act = await loadScopedAct(deps, actId);
    if (!act || (act.status !== "pending" && act.status !== "posting")) return "none";
    const docs = act.docs.filter((d) => !d.deleted);
    if (docs.length === 0 || docs.some((d) => d.qrExternalId === null)) return "none";
    summary.checked += 1;
    const port = portForAct(deps, act);
    const states: Array<{ id: string; processed: boolean; deleted: boolean }> = [];
    for (const doc of docs) {
      const qr = await port.read(doc.qrExternalId as number);
      states.push({ id: doc.id, processed: qr.processed === true, deleted: qr.deleted === true });
    }
    // Правка не дошла до Quick Resto: прерванная правка удаляет старый черновик раньше, чем
    // создаёт новый, — это не «удалили в Quick Resto». Досылка найдёт или создаст черновик.
    const synced = act.qrSyncedRevision !== null && act.qrSyncedRevision >= act.revision;
    if (!synced && states.some((s) => s.deleted)) return "resend";
    if (states.every((s) => s.deleted)) {
      if (await deps.db.markDeletedFromQr(act)) {
        summary.deleted += 1;
        // Журнал «Списаний» — только у списания: приготовления в нём нет.
        if (act.kind === "writeoff") await refreshJournalQuietly(deps.followUp, deps.scope, [act.occurredAt]);
      }
      return "final";
    }
    if (states.every((s) => s.processed && !s.deleted)) {
      if (await deps.db.markPostedFromQr(act)) {
        summary.posted += 1;
        // Журнал «Списаний» и удержание — только у списания: приготовления в нём нет.
        if (act.kind === "writeoff") {
          try {
            await deps.followUp?.afterPosted({
              accountId: act.accountId,
              venueId: act.venueId,
              actId: act.id,
              qrExternalIds: docs.map((d) => d.qrExternalId as number),
              occurredAt: act.occurredAt,
              payerPool: act.payerPool,
              source: "quickresto",
            });
          } catch (error) {
            console.error("[stock-acts] после проведения в Quick Resto:", error instanceof Error ? error.message : error);
          }
        }
      }
      return "final";
    }
    const gone = states.filter((s) => s.deleted);
    if (gone.length > 0 && act.status === "pending") {
      return (await deps.db.markDocsGoneInQr(act, gone.map((s) => s.id))) ? "resend" : "none";
    }
    return "none";
  });
}

/**
 * «Проведён» с ошибкой отмены проведения: статус доводится до Quick Resto. Проведение
 * снято везде — «Ждёт проведения»; проведено везде — ошибка снимается; вперемешку —
 * акт остаётся с ошибкой (её видно в карточке, повтор отмены продолжит). Так же проверяется
 * накладная, которую чтение Quick Resto видит непроведённой или пропавшей (`recheck`).
 */
async function checkUnpostState(deps: ReconcileDeps, brief: ReconcileActBrief, summary: ReconcileSummary) {
  const actId = brief.id;
  await withActLock(actId, async () => {
    const act = await loadScopedAct(deps, actId);
    if (!act || act.status !== "posted" || (act.lastError === null && !brief.recheck)) return;
    const docs = act.docs.filter((d) => !d.deleted && d.qrExternalId !== null);
    if (docs.length === 0) return;
    summary.checked += 1;
    const port = portForAct(deps, act);
    const processed: boolean[] = [];
    let deleted = 0;
    for (const doc of docs) {
      const qr = await port.read(doc.qrExternalId as number);
      if (qr.deleted === true) deleted += 1;
      processed.push(qr.processed === true && qr.deleted !== true);
    }
    if (brief.recheck && deleted === docs.length) {
      if (await deps.db.markDeletedFromQr(act)) summary.deleted += 1;
      return;
    }
    if (processed.every((p) => !p)) {
      if (await deps.db.markUnpostedFromQr(act)) {
        summary.unposted += 1;
        if (act.kind === "writeoff") await refreshJournalQuietly(deps.followUp, deps.scope, [act.occurredAt]);
      }
    } else if (processed.every((p) => p)) {
      await deps.db.clearLastError(act);
    }
  });
}

function needsSend(brief: ReconcileActBrief, age: number): boolean {
  // Quick Resto записал другую сумму: повтор раз за разом удалял бы и создавал черновик.
  if (brief.sendHold) return false;
  if (brief.status === "saved") return age >= SEND_AGE_MS;
  if (brief.status === "send_failed" || brief.status === "send_unknown") return age >= RETRY_MS;
  if (brief.status === "pending")
    return (brief.qrSyncedRevision === null || brief.qrSyncedRevision < brief.revision) && age >= SEND_AGE_MS;
  return false;
}

async function reconcileOne(deps: ReconcileDeps, brief: ReconcileActBrief, summary: ReconcileSummary) {
  const now = deps.now();
  const age = now - brief.updatedAt;

  if (brief.status === "rejected" || brief.status === "deleted") {
    if (age < RETRY_MS) return;
    const r = await removeStockActDrafts(deps, brief.id);
    if (r.ok) summary.removed += 1;
    else summary.errors += 1;
    return;
  }

  if (brief.status === "posted") {
    if (age >= STATE_CHECK_AGE_MS && stateCheckDue(brief.id, now)) await checkUnpostState(deps, brief, summary);
    return;
  }

  let resend = false;
  if ((brief.status === "pending" || brief.status === "posting") && age >= STATE_CHECK_AGE_MS && stateCheckDue(brief.id, now)) {
    const state = await checkQrState(deps, brief.id, summary);
    if (state === "final") return;
    resend = state === "resend";
  }

  if (resend || needsSend(brief, age)) {
    const r = await sendStockAct(deps, brief.id);
    if (r.status === "pending") summary.sent += 1;
    else summary.sendFailed += 1;
    if (r.status !== "pending") return;
  } else if (!(brief.status === "pending" && age >= SEND_AGE_MS) && !(brief.status === "posting" && age >= RETRY_MS)) {
    return;
  }
  if (!brief.autoPost || !deps.autopost) return;
  const posted = await autopostStockAct({ ...deps, commands: deps.autopost }, brief.id);
  if (posted?.ok) summary.posted += 1;
  else if (posted) summary.errors += 1;
}

/** Сверить, дослать и подчистить акты заведения `deps.scope`. Сбой акта не останавливает остальные. */
export async function reconcileStockActs(deps: ReconcileDeps): Promise<ReconcileSummary> {
  const summary: ReconcileSummary = {
    checked: 0,
    posted: 0,
    unposted: 0,
    deleted: 0,
    sent: 0,
    sendFailed: 0,
    removed: 0,
    errors: 0,
    deferred: 0,
  };
  const acts = await deps.db.listReconcileActs(deps.scope.venueId);
  for (let i = 0; i < acts.length; i += 1) {
    if (deps.deadline !== undefined && deps.now() >= deps.deadline) {
      summary.deferred = acts.length - i;
      break;
    }
    try {
      await reconcileOne(deps, acts[i], summary);
    } catch (error) {
      summary.errors += 1;
      console.error(`[stock-acts] акт ${acts[i].id}:`, error instanceof Error ? error.message : error);
    }
  }
  return summary;
}
