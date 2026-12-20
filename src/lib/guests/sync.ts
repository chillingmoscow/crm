import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import { financeSource } from "@/lib/sales/finance-source";
import { businessDate } from "@/lib/sales/time";
import { SalesRateLimitError } from "@/lib/sales/rate-limit";
import { advanceGuestReader, type GuestReaderJob } from "./source";
type Job = Omit<GuestReaderJob, "phase"> & {
  phase: GuestReaderJob["phase"] | "publish";
  id: string;
  account_id: string;
  venue_id: string;
  lease: string;
  request: { timezone: string; dayStartHour: number };
};
export async function scheduleGuestReads() {
  const result = await asLooseDb(createAdminClient()).rpc("crm_guest_schedule");
  if (result.error) throw Error("Не удалось запланировать чтение гостей");
  return Number(result.data ?? 0);
}
type Published = { done: boolean; cursor?: number };
/** Сохранение идёт частями по 500 клиентов (вызов PostgREST ограничен 8 с).
 * Аренда продлевается каждой частью; по истечении бюджета последняя часть
 * отпускает задание, и следующий запуск продолжит с того же места. */
const PUBLISH_BUDGET_MS = 15000;
const PUBLISH_RETRY_SECONDS = 60;
async function publishParts(
  db: ReturnType<typeof asLooseDb>,
  job: Job,
  first: Published,
) {
  const deadline = Date.now() + PUBLISH_BUDGET_MS;
  let state = first;
  while (!state.done) {
    const release = Date.now() > deadline;
    const next = await db.rpc("crm_guest_publish_next", {
      p_job: job.id,
      p_lease: job.lease,
      p_release: release,
    });
    if (next.error) throw Error(next.error.message);
    state = next.data as Published;
    if (release) break;
  }
  return state.done;
}
/** Функции crm_guest_manual_pending ещё нет (приложение выкачено раньше миграции 475):
 * сказать об этом в журнал один раз, а не на каждом тике. */
let manualPendingMissingLogged = false;
/** Есть ли ручное задание чтения гостей («Обновить базу»), которое можно взять сейчас:
 * его обработчик выполняет вне ротации полос (миграция 475). */
export async function hasManualGuestRead() {
  const result = await asLooseDb(createAdminClient()).rpc("crm_guest_manual_pending");
  if (result.error) {
    // PGRST202 — PostgREST не нашёл функцию, 42883 — её нет в базе.
    const code = (result.error as { code?: string }).code;
    if (code === "PGRST202" || code === "42883") {
      if (!manualPendingMissingLogged) {
        manualPendingMissingLogged = true;
        console.error(
          "[guest-read] нет crm_guest_manual_pending — примените миграцию 475; до этого ручное чтение идёт своей полосой",
        );
      }
      return false;
    }
    throw Error("Не удалось проверить очередь чтения гостей");
  }
  return result.data === true;
}
/** Reads the existing provider; never changes customers, groups, bonus balances,
 * transactions or Telegram. Manual CRM fields are preserved by publication.
 * `manual` — взять только ручное задание (ход вне ротации полос); иначе ручные — первыми. */
export async function processGuestRead(opts: { manual?: boolean } = {}) {
  const db = asLooseDb(createAdminClient()),
    // Без параметра — тот же вызов, что до 475 (crm_guest_claim() без ограничения «только ручные»).
    claim = opts.manual
      ? await db.rpc("crm_guest_claim", { p_manual: true })
      : await db.rpc("crm_guest_claim");
  if (claim.error) throw Error("Не удалось получить чтение гостей");
  const job = claim.data as Job | null;
  if (!job) return { idle: true };
  // Сбой части сохранения — повтор с того же курсора через минуту, без нового
  // чтения Quick Resto (база ограничивает число повторов).
  let publishing = job.phase === "publish";
  try {
    // Прерванное сохранение продолжается без нового чтения Quick Resto.
    if (job.phase === "publish")
      return {
        id: job.id,
        phase: job.phase,
        published: await publishParts(db, job, { done: false }),
      };
    const reader = { ...job, phase: job.phase };
    const { source, provider } = await financeSource({
      ...job,
      business_date: businessDate(
        new Date(),
        job.request.timezone,
        job.request.dayStartHour,
      ),
      provider: job.payload.provider,
    });
    const result = await advanceGuestReader(
      { ...reader, payload: { ...job.payload, provider } },
      { guests: source.guests, groups: source.guestGroups },
    );
    const saved =
      "publish" in result
        ? await db.rpc("crm_guest_publish", {
            p_job: job.id,
            p_lease: job.lease,
            p_facts: result.publish,
            p_provider: provider,
            p_groups: result.groups,
            p_verified_groups: result.verifiedGroups,
          })
        : await db.rpc("crm_guest_save_slice", {
            p_job: job.id,
            p_lease: job.lease,
            p_phase: result.phase,
            p_cursor: result.cursor,
            p_payload: result.payload,
          });
    if (saved.error) throw Error(saved.error.message);
    publishing = "publish" in result;
    const published = publishing
      ? await publishParts(db, job, saved.data as Published)
      : false;
    return { id: job.id, phase: job.phase, published };
  } catch (e) {
    const limited = e instanceof SalesRateLimitError;
    const message =
      e instanceof Error && e.name !== "ZodError"
        ? e.message
        : "Не удалось проверить данные гостей";
    const failed = await db.rpc("crm_guest_fail", {
      p_job: job.id,
      p_lease: job.lease,
      p_message: message,
      p_retry_seconds: limited
        ? Math.ceil(e.retryAfterMs / 1000)
        : publishing
          ? PUBLISH_RETRY_SECONDS
          : null,
    });
    if (failed.error)
      throw Error("Не удалось сохранить состояние чтения гостей");
    return { id: job.id, error: message };
  }
}
