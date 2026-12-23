"use server";
import { z } from "zod";
import { actionResult } from "@/lib/actions/result";
import { revalidatePath } from "next/cache";
import { CONNECT_TELEGRAM_PATH } from "@/lib/telegram-login/paths";
import { encryptSecret, decryptSecret } from "@/lib/integrations/crypto";
import { checked, integrationInput, integrationScope } from "@/lib/integrations/settings";
type SavedTelegram = {
  secret: { encrypted: string; iv: string; tag: string };
  bot_username: string | null;
  default_chat_id: string | null;
  candidate_chat_id: string | null;
  default_chat_title: string | null;
  candidate_chat_title: string | null;
};
async function chatTitle(token: string, id: string) {
  const response = await fetch(`https://api.telegram.org/bot${token}/getChat`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: id }), cache: "no-store", signal: AbortSignal.timeout(8000),
  });
  const body = await response.json();
  if (!response.ok || !body.ok) throw new Error("Бот не имеет доступа к выбранному чату");
  return String(body.result.title || [body.result.first_name, body.result.last_name].filter(Boolean).join(" ") || body.result.username || `Чат ${id}`).slice(0, 500);
}
export type TelegramLoginSettings = { clientId: string; require: boolean };
const NO_LOGIN: TelegramLoginSettings = { clientId: "", require: false };
async function readLogin(s: Awaited<ReturnType<typeof integrationScope>>): Promise<TelegramLoginSettings> {
  const row = await s.db.from<{ login_client_id: string | null; require_telegram: boolean }>("organization_telegram_settings")
    .select("login_client_id,require_telegram").eq("account_id", s.accountId).maybeSingle();
  // Code can reach prod before migration 536: keep the page, show the login as not configured.
  if (row.error) { console.error("[telegram-login] settings:", row.error.message); return NO_LOGIN; }
  return row.data ? { clientId: row.data.login_client_id ?? "", require: row.data.require_telegram } : NO_LOGIN;
}
async function readTelegramSettingsImpl(resolveTitles = false) {
  const s = await integrationScope();
  const [saved, login] = await Promise.all([s.db.from<SavedTelegram>("organization_telegram_settings")
    .select("secret,bot_username,default_chat_id,candidate_chat_id,default_chat_title,candidate_chat_title").eq("account_id", s.accountId).maybeSingle(), readLogin(s)]);
  const row = checked(saved);
  if (!row) return null;
  let defaultTitle = row.default_chat_title, candidateTitle = row.candidate_chat_title;
  if (resolveTitles && ((!defaultTitle && row.default_chat_id) || (!candidateTitle && row.candidate_chat_id))) {
    try {
      const token = decryptSecret(row.secret);
      const ids = [...new Set([!defaultTitle ? row.default_chat_id : null, !candidateTitle ? row.candidate_chat_id : null].filter((id): id is string => !!id))];
      const titles = new Map(await Promise.all(ids.map(async id => [id, await chatTitle(token, id).catch(() => null)] as const)));
      defaultTitle ||= titles.get(row.default_chat_id ?? "") ?? null;
      candidateTitle ||= titles.get(row.candidate_chat_id ?? "") ?? null;
    } catch { /* Saved connection remains visible if Telegram is unavailable. */ }
  }
  return { bot_username: row.bot_username, default_chat_id: row.default_chat_id, candidate_chat_id: row.candidate_chat_id,
    default_chat_title: defaultTitle, candidate_chat_title: candidateTitle, login };
}
async function saveOrganizationTelegramImpl(input: unknown) {
  const s = await integrationScope(true);
  const value = integrationInput(z.object({ token: z.string().trim().max(300).optional(), chat_id: z.string().trim().regex(/^-?\d+$/, "Укажите ID чата"),
    candidate_chat_id: z.string().trim().regex(/^-?\d+$/, "Укажите ID чата новых анкет").or(z.literal("")) }), input);
  const old = checked(await s.db.from<SavedTelegram>("organization_telegram_settings").select("secret").eq("account_id", s.accountId).maybeSingle());
  // Прежний секрет может не расшифроваться (сменили ключ): с новым токеном это не мешает.
  const oldToken = old ? (() => { try { return decryptSecret(old.secret); } catch (e) { if (!value.token) throw e; return ""; } })() : null;
  const token = value.token || oldToken || "";
  if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) throw new Error("Введите токен Telegram-бота");
  // Client ID выдан прежнему боту: с новым токеном вход настраивают заново.
  const resetLogin = oldToken !== null && oldToken !== token;
  let username: string;
  const titles = new Map<string, string>();
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/getMe`, { cache: "no-store", signal: AbortSignal.timeout(8000) });
    const body = await response.json();
    if (!response.ok || !body.ok || !body.result?.is_bot) throw new Error();
    username = String(body.result.username);
    for (const id of new Set([value.chat_id, value.candidate_chat_id].filter(Boolean))) titles.set(id, await chatTitle(token, id));
  } catch { throw new Error("Не удалось проверить бота и чаты. Проверьте токен и добавление бота в оба чата."); }
  checked(await s.db.from("organization_telegram_settings").upsert({ account_id: s.accountId,
    secret: value.token ? encryptSecret(token) : old!.secret, bot_username: username,
    default_chat_id: value.chat_id, candidate_chat_id: value.candidate_chat_id || null,
    default_chat_title: titles.get(value.chat_id), candidate_chat_title: titles.get(value.candidate_chat_id) ?? null,
    ...(resetLogin ? { login_client_id: null, require_telegram: false } : {}),
    verified_at: new Date().toISOString(), updated_at: new Date().toISOString(), updated_by: s.user.id }, { onConflict: "account_id" }));
  revalidatePath("/settings/integrations", "layout");
  return { bot_username: username, default_chat_id: value.chat_id, candidate_chat_id: value.candidate_chat_id || null,
    default_chat_title: titles.get(value.chat_id)!, candidate_chat_title: titles.get(value.candidate_chat_id) ?? null, login: resetLogin ? NO_LOGIN : await readLogin(s) };
}

async function saveTelegramLoginImpl(input: unknown): Promise<TelegramLoginSettings> {
  const s = await integrationScope(true);
  const value = integrationInput(z.object({ clientId: z.string().trim().regex(/^[1-9]\d{0,14}$/, "Client ID — только цифры, до 15 знаков").or(z.literal("")), require: z.boolean() })
    .refine(v => !v.require || v.clientId !== "", { message: "Укажите Client ID, чтобы требовать подключение Telegram" }), input);
  if (value.require) {
    // Вход проверен, если сам владелец вошёл кнопкой с этим Client ID на экране заслона (у него свой адрес в
    // @BotFather, вход из профиля его не проверяет) и этот ID записан сейчас.
    const profile = checked(await s.db.from<{ telegram_id: string | null }>("profiles").select("telegram_id").eq("id", s.user.id).single());
    const proof = profile.telegram_id ? checked(await s.db.from<{ id: string }>("audit_logs").select("id")
      .eq("account_id", s.accountId).eq("action_code", "staff.telegram.connected").eq("entity_id", s.user.id).eq("user_id", s.user.id)
      .eq("details->>after", profile.telegram_id).eq("details->>client_id", value.clientId).eq("details->>page", CONNECT_TELEGRAM_PATH).limit(1).maybeSingle()) : null;
    if (!proof) throw new Error("Сначала сохраните Client ID с выключенным переключателем и пройдите пробный вход кнопкой «Проверить вход»");
  }
  const rows = checked(await s.db.from<{ account_id: string }[]>("organization_telegram_settings")
    .update({ login_client_id: value.clientId || null, require_telegram: value.require, updated_at: new Date().toISOString(), updated_by: s.user.id })
    .eq("account_id", s.accountId).select("account_id"));
  if (!rows?.length) throw new Error("Сначала подключите Telegram-бота");
  revalidatePath("/settings/integrations/telegram");
  return value;
}

export type FinesChatSettings = { chat_id: string | null; title: string | null; notify_from: string | null };
async function readFinesChatImpl(resolveTitle = false): Promise<FinesChatSettings | null> {
  const s = await integrationScope();
  const result = await s.db.from<{ secret: SavedTelegram["secret"]; fines_chat_id: string | null; fines_notify_from: string | null }>("organization_telegram_settings")
    .select("secret,fines_chat_id,fines_notify_from").eq("account_id", s.accountId).maybeSingle();
  // Code can reach prod before the fines-chat columns do: hide the section, keep the page.
  if (result.error) return null;
  const row = result.data;
  if (!row) return null;
  let title: string | null = null;
  if (resolveTitle && row.fines_chat_id) {
    try { title = await chatTitle(decryptSecret(row.secret), row.fines_chat_id); } catch { /* Title is optional. */ }
  }
  return { chat_id: row.fines_chat_id, title, notify_from: row.fines_notify_from };
}
async function saveFinesChatImpl(input: unknown) {
  const s = await integrationScope();
  const value = integrationInput(z.object({ chat_id: z.string().trim().regex(/^-?\d+$/, "Укажите числовой ID чата").or(z.literal("")), enabled: z.boolean() })
    .refine(v => !v.enabled || v.chat_id !== "", { message: "Укажите ID чата штрафов и премий" }), input);
  const { error } = await s.client.rpc("payroll_save_fines_chat", { p_chat_id: value.chat_id || null, p_enabled: value.enabled });
  if (error) throw new Error(/[а-яё]/i.test(error.message) ? error.message : "Не удалось сохранить чат штрафов и премий");
  revalidatePath("/settings/integrations/telegram");
  return readFinesChatImpl(true);
}

export type TelegramSettingsView = Awaited<ReturnType<typeof readTelegramSettingsImpl>>;

// Действия возвращают ошибку текстом, а не исключением: в рабочей сборке Next.js
// заменяет текст брошенного исключения английской заглушкой (см. lib/actions/result).
export async function readTelegramSettings(resolveTitles = false) {
  return actionResult(() => readTelegramSettingsImpl(resolveTitles), "Не удалось загрузить настройки Telegram");
}
export async function saveOrganizationTelegram(input: unknown) {
  return actionResult(() => saveOrganizationTelegramImpl(input), "Не удалось сохранить настройки Telegram");
}
export async function saveTelegramLogin(input: TelegramLoginSettings) {
  return actionResult(() => saveTelegramLoginImpl(input), "Не удалось сохранить вход через Telegram");
}
export async function readFinesChat(resolveTitle = false) {
  return actionResult(() => readFinesChatImpl(resolveTitle), "Не удалось загрузить чат штрафов и премий");
}
export async function saveFinesChat(input: unknown) {
  return actionResult(() => saveFinesChatImpl(input), "Не удалось сохранить чат штрафов и премий");
}
