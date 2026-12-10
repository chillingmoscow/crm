"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { actionResult } from "@/lib/actions/result";
import { writeAuditEvent } from "@/lib/audit/write";
import { encryptSecret } from "@/lib/integrations/crypto";
import { checked, integrationInput, integrationScope, requireIntegrationVenue } from "@/lib/integrations/settings";
import { BOT_BUSY_TEXT, botBaseUrlError, botResultSummary, botSyncErrorText, normalizeBotBaseUrl, planBotResync, planBotSave, botSavePatch, type BotResultSummary, type BotSavedRow } from "@/lib/guests/bot-connection";
import { isStopping } from "@/lib/process-stopping";
import {
  BOT_DB_FALLBACK,
  BOT_SYNC_BUDGET_MS,
  claimBotConnection,
  finishBotConnection,
  syncBotConnection,
  type BotSyncResult,
} from "@/lib/guests/bot-sync";

/**
 * Подключение «Telegram-бот гостей» (спека 2026-12-10-guest-bot-link-design). Только владелец
 * организации. Адрес и ключ лежат в `crm_bot_connections` (admin-клиент); ключ шифруется
 * `encryptSecret` и к клиенту не возвращается никогда.
 */

type ConnectionRow = {
  venue_id: string; bot_venue_id: number; base_url: string; enabled: boolean;
  last_ok_at: string | null; last_error: string | null; last_error_at: string | null; last_result: unknown;
};

export type BotConnectionView = {
  venueId: string;
  botVenueId: number;
  baseUrl: string;
  enabled: boolean;
  lastOkAt: string | null;
  /** Последняя ошибка словами; после удачного опроса — null. */
  lastError: string | null;
  lastErrorAt: string | null;
  lastResult: BotResultSummary | null;
} | null;

const COLUMNS = "venue_id,bot_venue_id,base_url,enabled,last_ok_at,last_error,last_error_at,last_result";

async function readBotConnectionImpl(): Promise<BotConnectionView> {
  const s = await integrationScope(true);
  const row = checked(await s.db.from<ConnectionRow>("crm_bot_connections").select(COLUMNS).eq("account_id", s.accountId).maybeSingle());
  if (!row) return null;
  return {
    venueId: row.venue_id,
    botVenueId: row.bot_venue_id,
    baseUrl: row.base_url,
    enabled: row.enabled,
    lastOkAt: row.last_ok_at,
    lastError: botSyncErrorText(row.last_error),
    lastErrorAt: row.last_error ? row.last_error_at : null,
    lastResult: botResultSummary(row.last_result),
  };
}

const inputSchema = z.object({
  baseUrl: z.string().max(1000),
  /** Пустая строка — оставить сохранённый ключ. */
  key: z.string().max(2000),
  venueId: z.string().uuid("Выберите заведение"),
  botVenueId: z.number({ message: "Укажите номер заведения в боте" }).int("Номер заведения в боте — целое число")
    .min(1, "Номер заведения в боте — от 1").max(1_000_000, "Номер заведения в боте слишком большой"),
  enabled: z.boolean(),
});
export type BotConnectionInput = z.infer<typeof inputSchema>;

async function saveBotConnectionImpl(input: unknown) {
  const s = await integrationScope(true);
  const value = integrationInput(inputSchema, input);
  const baseUrl = normalizeBotBaseUrl(value.baseUrl);
  const urlError = botBaseUrlError(baseUrl);
  if (urlError) throw new Error(urlError);
  await requireIntegrationVenue(value.venueId);
  const key = value.key.trim();
  if (/\s/.test(key)) throw new Error("В ключе не должно быть пробелов");

  const old = checked(await s.db.from<BotSavedRow>("crm_bot_connections")
    .select("base_url,venue_id,bot_venue_id,sync_started_at").eq("account_id", s.accountId).maybeSingle());
  if (!old && !key) throw new Error("Укажите ключ бота");
  const plan = planBotSave(old, { baseUrl, venueId: value.venueId, botVenueId: value.botVenueId, keyChanged: !!key }, Date.now());
  if ("error" in plan) throw new Error(plan.error);
  const secret = key ? encryptSecret(key) : null;
  const now = new Date().toISOString();
  const payload: Record<string, unknown> = {
    base_url: baseUrl, venue_id: value.venueId, bot_venue_id: value.botVenueId, enabled: value.enabled,
    // Следующий опрос — в ближайший тик, чтобы новые адрес и ключ проверились сразу.
    next_sync_at: now, updated_at: now,
    ...(secret ? { key_encrypted: secret.encrypted, key_iv: secret.iv, key_tag: secret.tag } : {}),
    // Другой бот или заведения — курсор с начала; новый ключ или адрес — без прежней ошибки
    // и без захвата идущего прохода (его итог не запишется), см. planBotSave.
    ...botSavePatch(plan),
  };

  let write;
  if (old) {
    let upd = s.db.from<{ account_id: string }[]>("crm_bot_connections").update(payload).eq("account_id", s.accountId);
    // Сброс курсора — только если с прочтения никто не захватил подключение на опрос
    // (сравнить-и-записать через is/eq, см. claimBotConnection).
    if (plan.resetCursor) upd = old.sync_started_at == null ? upd.is("sync_started_at", null) : upd.eq("sync_started_at", old.sync_started_at);
    write = upd;
  } else {
    write = s.db.from<{ account_id: string }[]>("crm_bot_connections").insert({ ...payload, account_id: s.accountId, created_by: s.user.id });
  }
  const rows = checked(await write.select("account_id"));
  if (!rows?.length) throw new Error(plan.resetCursor ? "Идёт опрос бота — сохраните через минуту" : "Подключение не сохранилось. Обновите страницу и попробуйте ещё раз");

  // Без адреса и ключа: журнал читают не только владельцы.
  await writeAuditEvent({
    accountId: s.accountId, venueId: value.venueId, userId: s.user.id, actionCode: "integration.updated",
    entityType: "integration", entityId: null, details: { provider: "bot", enabled: value.enabled, key_changed: !!secret },
  });
  revalidatePath("/settings/integrations", "layout");
}

/**
 * «Загрузить заново»: курсор с начала журнала бота, опрос — в ближайший тик (`planBotResync`).
 * Сравнить-и-записать по `sync_started_at`: опрос, захваченный после чтения, — тот же отказ.
 */
async function resyncBotImpl() {
  const s = await integrationScope(true);
  const row = checked(await s.db.from<{ venue_id: string; enabled: boolean; sync_started_at: string | null }>("crm_bot_connections")
    .select("venue_id,enabled,sync_started_at").eq("account_id", s.accountId).maybeSingle());
  const plan = planBotResync(row, Date.now());
  if (!row || "error" in plan) throw new Error("error" in plan ? plan.error : "Сначала подключите бота");
  let upd = s.db.from<{ account_id: string }[]>("crm_bot_connections").update(plan.patch).eq("account_id", s.accountId).eq("enabled", true);
  upd = row.sync_started_at == null ? upd.is("sync_started_at", null) : upd.eq("sync_started_at", row.sync_started_at);
  const rows = checked(await upd.select("account_id"));
  if (!rows?.length) throw new Error(BOT_BUSY_TEXT);
  await writeAuditEvent({
    accountId: s.accountId, venueId: row.venue_id, userId: s.user.id, actionCode: "integration.updated",
    entityType: "integration", entityId: null, details: { provider: "bot", action: "resync" },
  });
  revalidatePath("/settings/integrations", "layout");
}

export type BotSyncNowResult = { error: string | null; more: boolean; summary: BotResultSummary };

/** «Обновить сейчас»: один проход с тем же захватом, что у cron (срок `next_sync_at` не ждём). */
async function syncBotNowImpl(): Promise<BotSyncNowResult> {
  const s = await integrationScope(true);
  // Процесс останавливается (выкатка) — проход не начинаем, как и шаг cron.
  if (isStopping()) throw new Error("Сервер перезапускается — попробуйте через минуту");
  const conn = await claimBotConnection(s.accountId);
  if (!conn) {
    const row = checked(await s.db.from<{ enabled: boolean }>("crm_bot_connections").select("enabled").eq("account_id", s.accountId).maybeSingle());
    if (!row) throw new Error("Сначала подключите бота");
    if (!row.enabled) throw new Error("Опрос бота выключен");
    throw new Error("Опрос уже идёт");
  }
  let result: BotSyncResult;
  try {
    result = await syncBotConnection(conn, { deadline: Date.now() + BOT_SYNC_BUDGET_MS });
  } catch {
    console.error("[guest-bot] ручной проход: db");
    result = { pages: 0, created: 0, linked: 0, updated: 0, removed: 0, skipped: 0, failure: "db", more: false, dbError: BOT_DB_FALLBACK };
  }
  await finishBotConnection(conn, result);
  revalidatePath("/settings/integrations", "layout");
  return {
    error: result.failure ? botSyncErrorText(result.failure === "db" ? (result.dbError ?? BOT_DB_FALLBACK) : result.failure) : null,
    more: result.more,
    summary: { created: result.created, linked: result.linked, updated: result.updated, more: result.more },
  };
}

// Ошибка — текстом, а не исключением (см. lib/actions/result).
export async function readBotConnection() {
  return actionResult(() => readBotConnectionImpl(), "Не удалось загрузить подключение бота");
}
export async function saveBotConnection(input: unknown) {
  return actionResult(() => saveBotConnectionImpl(input), "Не удалось сохранить подключение бота");
}
export async function syncBotNow() {
  return actionResult(() => syncBotNowImpl(), "Не удалось опросить бота");
}
export async function resyncBot() {
  return actionResult(() => resyncBotImpl(), "Не удалось загрузить гостей бота заново");
}
