"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { actionResult } from "@/lib/actions/result";
import { writeAuditEvent } from "@/lib/audit/write";
import { encryptSecret } from "@/lib/integrations/crypto";
import { certificateExpiry } from "@/lib/integrations/banks/certificate";
import { bankOwnerScope, bankPageData } from "@/lib/integrations/banks/data";
import { moscowDay } from "@/lib/integrations/banks/normalize";
import { syncBankConnection } from "@/lib/integrations/banks/sync";
import type { BankCredentials, BankDayRow, BankOperationRow } from "@/lib/integrations/banks/types";
import { checked, integrationInput } from "@/lib/integrations/settings";
import { fetchAllRows } from "@/lib/supabase/fetch-all";

/**
 * Банковские подключения. Только владелец. Ключи шифруются и в браузер не возвращаются;
 * тексты ошибок zod — свои, без введённых значений.
 */
const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();
const secret = (label: string, max: number) => z.string().min(8, `Проверьте поле «${label}»`).max(max, `Поле «${label}» слишком длинное`);
const day = z.string().date("Укажите дату");

const base = z.object({ provider: z.enum(["tbank", "sber"]), accountId: z.string().uuid("Выберите счёт"), from: day });
const tbankKeys = z.object({ token: secret("Токен", 16000) });
const sberKeys = z.object({
  clientId: z.string().regex(/^[a-zA-Z0-9-]{4,200}$/, "Проверьте поле «Client ID»"),
  clientSecret: secret("Client secret", 256),
  secretExpires: z.string().date("Укажите, до какого дня действует Client secret"),
  refreshToken: secret("Refresh token", 16000),
  passphrase: z.string().min(1, "Введите пароль сертификата").max(500, "Пароль сертификата слишком длинный"),
});

async function saveImpl(form: FormData): Promise<{ id: string }> {
  const s = await bankOwnerScope();
  const input = integrationInput(base, { provider: text(form, "provider"), accountId: text(form, "bank_account_id"), from: text(form, "sync_from") });
  if (input.from > moscowDay()) throw new Error("Дата начала загрузки не может быть в будущем");
  const account = checked(await s.db.from<{ id: string; account_number: string | null; currency: string; type: string; legal_entity_id: string }>("bank_accounts")
    .select("id,account_number,currency,type,legal_entity_id").eq("account_id", s.accountId).eq("id", input.accountId).is("deleted_at", null).maybeSingle());
  if (!account || account.type !== "checking" || account.currency !== "RUB" || !/^\d{20}$/.test(account.account_number ?? "")) throw new Error("Выберите рублёвый расчётный счёт с заполненным номером");
  const legal = checked(await s.db.from<{ legal_form: string | null; inn: string | null }>("legal_entities").select("legal_form,inn").eq("account_id", s.accountId).eq("id", account.legal_entity_id).single());
  if (legal.legal_form !== "OOO") throw new Error("Подключаются только счета ООО. Проверьте юрлицо счёта в «Счетах и кассах»");
  const old = checked(await s.db.from<{ provider: string; account_number: string }>("bank_statement_connections").select("provider,account_number").eq("account_id", s.accountId).eq("bank_account_id", account.id).maybeSingle());
  if (old && old.provider !== input.provider) throw new Error("Этот счёт уже связан с другим банком");
  if (old && old.account_number !== account.account_number) throw new Error("Номер счёта в «Счетах и кассах» изменился. Верните прежний номер или отключите счёт и подключите заново");

  const credentials: BankCredentials = { token: "" };
  let secretExpires: string | null = null, certificateExpires: string | null = null;
  if (input.provider === "sber") {
    if (!/^\d{10}$/.test(legal.inn ?? "")) throw new Error("Для Сбера заполните ИНН юрлица счёта");
    const keys = integrationInput(sberKeys, { clientId: text(form, "client_id"), clientSecret: text(form, "client_secret"), secretExpires: text(form, "secret_expires_on"), refreshToken: text(form, "refresh_token"), passphrase: String(form.get("passphrase") ?? "") });
    if (keys.secretExpires < moscowDay()) throw new Error("Срок Client secret уже прошёл. Выпустите новый в кабинете Сбера");
    const file = form.get("certificate");
    if (!(file instanceof File) || file.size === 0 || file.size > 512_000) throw new Error("Добавьте сертификат Сбера в формате P12 или PFX, до 500 КБ");
    const pfx = Buffer.from(await file.arrayBuffer());
    certificateExpires = certificateExpiry(pfx, keys.passphrase);
    if (certificateExpires && certificateExpires < moscowDay()) throw new Error("Срок сертификата уже прошёл. Выпустите новый в кабинете Сбера");
    secretExpires = keys.secretExpires;
    Object.assign(credentials, { clientId: keys.clientId, clientSecret: keys.clientSecret, refreshToken: keys.refreshToken, pfx: pfx.toString("base64"), passphrase: keys.passphrase });
  } else {
    credentials.token = integrationInput(tbankKeys, { token: text(form, "token") }).token;
  }
  const e = encryptSecret(JSON.stringify(credentials));
  const saved = await s.db.rpc("bank_statement_save", { p_input: {
    account_id: s.accountId, bank_account_id: account.id, account_number: account.account_number, provider: input.provider, sync_from: input.from,
    credentials_encrypted: e.encrypted, credentials_iv: e.iv, credentials_tag: e.tag,
    secret_expires_on: secretExpires, certificate_expires_on: certificateExpires, created_by: s.user.id,
  } });
  const id = checked(saved) as string;
  await audit(s, { bank: input.provider, action: old ? "keys_changed" : "connected" });
  revalidatePath("/settings/integrations", "layout");
  return { id };
}

/** В журнал — только банк и действие: журнал читают не только владельцы. */
function audit(s: { accountId: string; user: { id: string } }, details: { bank: string; action: string }) {
  return writeAuditEvent({ accountId: s.accountId, venueId: null, userId: s.user.id, actionCode: "integration.updated", entityType: "integration", entityId: null, details: { provider: "bank", ...details } });
}

async function ownConnection(s: Awaited<ReturnType<typeof bankOwnerScope>>, id: string) {
  const row = checked(await s.db.from<{ id: string; provider: string; status: string }>("bank_statement_connections").select("id,provider,status").eq("account_id", s.accountId).eq("id", integrationInput(z.string().uuid(), id)).maybeSingle());
  if (!row) throw new Error("Подключение не найдено");
  return row;
}

/** «Проверить сейчас»: один день. Ошибка банка — обычный ответ, она уже записана в подключение. */
async function checkImpl(id: string): Promise<{ error: string | null }> {
  const s = await bankOwnerScope();
  const row = await ownConnection(s, id);
  const r = await syncBankConnection({ id: row.id, force: true });
  revalidatePath("/settings/integrations", "layout");
  if (r.idle) throw new Error("Выписка уже загружается или подключение приостановлено");
  return { error: r.error ?? null };
}

async function pauseImpl(id: string, paused: boolean) {
  const s = await bankOwnerScope();
  const row = await ownConnection(s, id);
  const changed = checked(await s.db.rpc("bank_statement_pause", { p_id: row.id, p_account: s.accountId, p_paused: paused === true }));
  if (changed) await audit(s, { bank: row.provider, action: paused ? "paused" : "resumed" });
  revalidatePath("/settings/integrations", "layout");
}

/** Дата начала — отдельно от ключей: чтобы её сдвинуть, вводить их заново не нужно. */
async function startImpl(id: string, from: string) {
  const s = await bankOwnerScope();
  const row = await ownConnection(s, id);
  const d = integrationInput(day, from);
  if (d > moscowDay()) throw new Error("Дата начала загрузки не может быть в будущем");
  const changed = checked(await s.db.rpc("bank_statement_start", { p_id: row.id, p_account: s.accountId, p_from: d }));
  if (changed) await audit(s, { bank: row.provider, action: "start_changed" });
  revalidatePath("/settings/integrations", "layout");
}

/** Удаляет ключи и загруженную выписку. Учёта выписка не касается, и загрузить её можно заново. */
async function disconnectImpl(id: string) {
  const s = await bankOwnerScope();
  const row = await ownConnection(s, id);
  const removed = checked(await s.db.from<{ id: string }[]>("bank_statement_connections").delete().eq("account_id", s.accountId).eq("id", row.id).select("id"));
  if (!removed?.length) throw new Error("Подключение не найдено");
  await audit(s, { bank: row.provider, action: "disconnected" });
  revalidatePath("/settings/integrations", "layout");
}

/** Перечитать один день: расхождение старше двух недель иначе ждало бы ночного прохода. */
async function rereadImpl(id: string, on: string): Promise<{ error: string | null }> {
  const s = await bankOwnerScope();
  const row = await ownConnection(s, id);
  if (row.status !== "active" && row.status !== "error") throw new Error("Сначала возобновите загрузку и проверьте подключение");
  const r = await syncBankConnection({ id: row.id, force: true, day: integrationInput(day, on) });
  revalidatePath("/settings/integrations", "layout");
  if (r.idle) throw new Error("Выписка сейчас загружается. Повторите через минуту");
  return { error: r.error ?? null };
}

async function daysImpl(id: string, month: string): Promise<BankDayRow[]> {
  const s = await bankOwnerScope();
  const row = await ownConnection(s, id);
  const m = integrationInput(z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Выберите месяц"), month);
  const end = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)), 0)).toISOString().slice(0, 10);
  return checked(await s.db.from<BankDayRow[]>("bank_statement_days")
    .select("day,income,expense,income_count,expense_count,bank_opening,bank_closing,bank_income,bank_expense,final,problem")
    .eq("account_id", s.accountId).eq("connection_id", row.id).gte("day", `${m}-01`).lte("day", end).order("day", { ascending: false })) ?? [];
}

async function operationsImpl(id: string, on: string): Promise<BankOperationRow[]> {
  const s = await bankOwnerScope();
  const row = await ownConnection(s, id);
  const d = integrationInput(day, on);
  // За день бывает больше тысячи операций эквайринга: PostgREST молча отрезал бы остаток.
  return fetchAllRows<BankOperationRow>(() => s.db.from<BankOperationRow[]>("bank_statement_operations")
    .select("id,occurred_at,direction,amount,description,counterparty_name,document_number,removed_at")
    .eq("account_id", s.accountId).eq("connection_id", row.id).eq("statement_day", d).order("occurred_at"));
}

export async function saveBankConnection(form: FormData) { return actionResult(() => saveImpl(form), "Не удалось сохранить подключение банка"); }
export async function checkBankConnection(id: string) { return actionResult(() => checkImpl(id), "Не удалось проверить подключение"); }
export async function pauseBankConnection(id: string, paused: boolean) { return actionResult(() => pauseImpl(id, paused), "Не удалось изменить подключение"); }
export async function changeBankStart(id: string, from: string) { return actionResult(() => startImpl(id, from), "Не удалось изменить дату начала"); }
export async function disconnectBank(id: string) { return actionResult(() => disconnectImpl(id), "Не удалось отключить счёт"); }
export async function rereadBankDay(id: string, on: string) { return actionResult(() => rereadImpl(id, on), "Не удалось перечитать день"); }
export async function readBankPage() { return actionResult(async () => bankPageData(await bankOwnerScope()), "Не удалось загрузить подключения банков"); }
export async function readBankDays(id: string, month: string) { return actionResult(() => daysImpl(id, month), "Не удалось загрузить сверку"); }
export async function readBankDayOperations(id: string, on: string) { return actionResult(() => operationsImpl(id, on), "Не удалось загрузить операции дня"); }
