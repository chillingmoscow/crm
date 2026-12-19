import type { LooseDb } from "@/lib/supabase/loose";

/** Причина из справочника Quick Resto (`core.dictionaries.orderdiscardreasons`). */
export type IncomingReason = {
  id: number;
  description: string;
  withdrawFromStore: boolean;
  deleted: boolean;
  /** Объект причины из Quick Resto целиком. */
  raw: unknown;
};

/** Строка `stock_discard_reasons` в том виде, в каком её читает синк. */
export type CurrentReason = {
  externalId: number;
  title: string;
  withdraw: boolean;
  deleted: boolean;
  hidden: boolean;
  photoRequired: boolean;
  raw: unknown;
};

/** Причина, для которой фото при списании не требуется (решение владельца). */
const REASON_WITHOUT_PHOTO = "Расходные материалы";

/**
 * Сравнение справочника Quick Resto с сохранённым. `hidden` и `photoRequired`
 * принадлежат Sheerly (их правят в настройках), поэтому у существующих причин
 * переносятся как есть; новой причине фото обязательно, кроме «Расходных
 * материалов».
 */
export function diffReasons(
  current: CurrentReason[],
  incoming: IncomingReason[],
): { upserts: CurrentReason[]; unchanged: number } {
  const byId = new Map(current.map((row) => [row.externalId, row]));
  const upserts: CurrentReason[] = [];
  let unchanged = 0;
  const seen = new Set<number>();
  for (const reason of incoming) {
    seen.add(reason.id);
    const title = reason.description.trim();
    const existing = byId.get(reason.id);
    if (!existing) {
      upserts.push({
        externalId: reason.id,
        title,
        withdraw: reason.withdrawFromStore,
        deleted: reason.deleted,
        hidden: false,
        photoRequired: title !== REASON_WITHOUT_PHOTO,
        raw: reason.raw,
      });
      continue;
    }
    if (
      existing.title === title &&
      existing.withdraw === reason.withdrawFromStore &&
      existing.deleted === reason.deleted &&
      JSON.stringify(existing.raw) === JSON.stringify(reason.raw)
    ) {
      unchanged += 1;
      continue;
    }
    upserts.push({
      ...existing,
      title,
      withdraw: reason.withdrawFromStore,
      deleted: reason.deleted,
      raw: reason.raw,
    });
  }
  // Пропавшие из справочника причины выбрать нельзя; hidden и фото сохраняются.
  // Пустой ответ за «все удалены» не считаем: это скорее сбой чтения.
  if (incoming.length > 0) {
    for (const row of current) {
      if (seen.has(row.externalId) || row.deleted) continue;
      upserts.push({ ...row, deleted: true });
    }
  }
  return { upserts, unchanged };
}

type ReasonRow = {
  external_id: number;
  title: string;
  withdraw: boolean;
  deleted: boolean;
  hidden: boolean;
  photo_required: boolean;
  raw: unknown;
};

/** Обновляет причины заведения из справочника Quick Resto. */
export async function syncDiscardReasons(
  admin: LooseDb,
  input: { accountId: string; venueId: string; reasons: IncomingReason[] },
): Promise<{ added: number; changed: number }> {
  const { data, error } = await admin
    .from<ReasonRow[]>("stock_discard_reasons")
    .select("external_id, title, withdraw, deleted, hidden, photo_required, raw")
    .eq("account_id", input.accountId)
    .eq("venue_id", input.venueId);
  if (error) throw new Error(`Не удалось прочитать причины списания: ${error.message}`);
  const current: CurrentReason[] = (data ?? []).map((row) => ({
    externalId: Number(row.external_id),
    title: row.title,
    withdraw: row.withdraw,
    deleted: row.deleted,
    hidden: row.hidden,
    photoRequired: row.photo_required,
    raw: row.raw,
  }));
  const { upserts } = diffReasons(current, input.reasons);
  if (upserts.length === 0) return { added: 0, changed: 0 };

  const known = new Set(current.map((row) => row.externalId));
  const now = new Date().toISOString();
  const { error: upsertError } = await admin.from("stock_discard_reasons").upsert(
    upserts.map((row) => ({
      account_id: input.accountId,
      venue_id: input.venueId,
      external_id: row.externalId,
      title: row.title,
      withdraw: row.withdraw,
      deleted: row.deleted,
      hidden: row.hidden,
      photo_required: row.photoRequired,
      raw: row.raw ?? {},
      synced_at: now,
    })),
    { onConflict: "venue_id,external_id" },
  );
  if (upsertError) throw new Error(`Не удалось сохранить причины списания: ${upsertError.message}`);
  const added = upserts.filter((row) => !known.has(row.externalId)).length;
  return { added, changed: upserts.length - added };
}
