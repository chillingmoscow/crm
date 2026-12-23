"use server";

// Акты списания, приготовления и переработки, оформленные в Sheerly: действия сотрудника и ответственного.
// Права и состояние акта проверяет база (RPC 526); здесь — заведение, право проводить для
// действий, где Quick Resto меняется раньше команды базы, и порядок «база → Quick Resto».
// Заведение берётся из сессии (`get_active_venue_id`): на станции профиль не используется.

import { cookies, headers } from "next/headers";
import { after } from "next/server";
import { z } from "zod";
import { actionResult } from "@/lib/actions/result";
import { errorText } from "@/lib/actions/error-text";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb, type LooseDb } from "@/lib/supabase/loose";
import { chunk, fetchAllRows } from "@/lib/supabase/fetch-all";
import { mediaUrl } from "@/lib/storage/media";
import { avatarThumbUrl } from "@/lib/people/avatar-thumb";
import { masterDepartmentIds, type WriteoffSuggestionRuleVersion } from "@/lib/stock/writeoff-pool-suggestion";
import { sendAndPostStockAct } from "@/lib/stock/acts/autopost";
import { createAutopostDeps, createStockActDeps, readStoreStock } from "@/lib/stock/acts/runtime";
import { isSupplyPaidInQr, itemRole, portForAct, productClassOf, removeStockActDrafts, sendStockAct, syncStockActEdits } from "@/lib/stock/acts/send";
import { SUPPLY_PAID_ERROR } from "@/lib/stock/acts/supply-doc";
import { postStockAct, unpostStockAct, type Shortage } from "@/lib/stock/acts/post";
import { storeStockActPhoto } from "@/lib/stock/acts/photos";
import { qrErrorText } from "@/lib/stock/acts/ports";
import { runWithConcurrency } from "@/lib/run-with-concurrency";
import { cookingComponents, parseRouteCardRows, round5, type RouteCardRow } from "@/lib/stock/acts/cooking";
import { WS_KEY_COOKIE } from "@/lib/workstation/cookie-names";
import { COOKING_ISSUE_TEXT, isPhoneUserAgent, MAX_PHOTOS, maxLines, whenIssue, whenToMs, type ActKind, type CookingLineIssue } from "@/lib/stock/acts/form";
import { parseProcessingTemplates, ruleFor, type ProcessingTemplate, type ProcessingTemplateView } from "@/lib/stock/acts/processing";
import { readPendingActs, type PendingActs } from "@/lib/stock/acts/pending";
import { actScope as scope, canCreate, canPost, venueTimezone, type ActScope as Scope } from "@/lib/stock/acts/scope";
import { localTimestamp } from "@/lib/sales/time";
import { stockLevels } from "@/lib/stock/acts/stock-levels";
import { madeProducts, withdrawals, type WithdrawResult } from "@/lib/stock/acts/withdraw";
import {
  COOKING_PRODUCT_KINDS,
  SUPPLY_PRODUCT_KINDS,
  PRODUCT_SEARCH_LIMIT,
  WRITEOFF_PRODUCT_KINDS,
  categoryFilter,
  productSearchFilter,
  rankProducts,
} from "@/lib/stock/acts/product-search";
import {
  buildStockActCards,
  type RawAct,
  type RawDoc,
  type RawLine,
  type RawPhoto,
  type StockActCard,
} from "@/lib/stock/acts/card";
import type { PayerPool } from "@/lib/stock/acts/ports";

/** Остатки позиций акта: `unavailable` — Quick Resto не ответил или акт ещё не отправлен. */
export type StockActStock =
  | {
      kind: "ready";
      /** Списание: что снимет со склада каждая строка — сам товар или продукты по техкарте. */
      lines: WithdrawResult[];
      /**
       * Только у приготовления: расход по составу (`quantity`) и «на складе сейчас → станет»;
       * `before`/`after` — null, если Quick Resto не отдал остаток компонента.
       */
      components?: StockActComponent[];
    }
  | { kind: "unavailable"; reason: string };
export type StockActComponent = {
  name: string;
  unitName: string | null;
  quantity: number;
  before: number | null;
  after: number | null;
};
export type ActProductOption = {
  id: string;
  name: string;
  kind: string;
  unitName: string | null;
  groupName: string | null;
  photoUrl: string | null;
  photoFullUrl: string | null;
};
/** Табак шаблона переработки; `stock` — остаток на складе «откуда», null — неизвестен. */
export type ProcessingProduct = ActProductOption & { stock: number | null };
export type ProcessingProducts = { products: ProcessingProduct[]; stockError: string | null };

const MY_ACTS_DAYS = 30;
/** Дольше форма переработки остатков не ждёт: без них позиции уже можно искать и отправлять. */
const STOCK_WAIT_MS = 6_000;
const uuid = z.string().uuid();
const revisionSchema = z.number().int().min(1);
/** У каждого вида свой раздел: он читает только свои акты. */
const kindSchema = z.enum(["writeoff", "cooking", "processing", "supply"]);

/** Акт оформляют с телефона (не со станции): тогда обязательны фото и комментарий. */
async function fromPhone() {
  const [head, jar] = await Promise.all([headers(), cookies()]);
  return !jar.has(WS_KEY_COOKIE) && isPhoneUserAgent(head.get("user-agent"));
}

function requirePost(s: Scope, kind?: ActKind) {
  if (!canPost(s, kind)) throw new Error("Нет права проводить акты");
}

/**
 * Право проводить именно этот акт — там, где Quick Resto читается или меняется раньше команды
 * базы. Акт читается под RLS: чужой акт вида, который человек не проводит, для него не найден.
 */
async function requirePostAct(s: Scope, actId: string) {
  requirePost(s);
  const row = await s.db.from<{ kind: string }>("stock_acts").select("kind").eq("id", actId).maybeSingle();
  if (row.error || !row.data) throw new Error("Акт не найден");
  requirePost(s, kindSchema.parse(row.data.kind));
}

// ---------------------------------------------------------------------------
// Сохранение, фото, удаление
// ---------------------------------------------------------------------------

const lineSchema = z.object({
  productId: uuid,
  quantity: z.number().positive().max(10000),
});
const saveSchema = z.object({
  venueId: uuid,
  actId: uuid.optional(),
  revision: z.number().int().min(0).optional(),
  requestKey: uuid,
  /** Накладную сохраняет своё действие: `documents/supplies/supply-actions.ts`. */
  kind: z.enum(["writeoff", "cooking", "processing"]),
  comment: z.string().max(1000).nullable(),
  reasonExternalId: z.number().int().positive().nullable(),
  /** Переработка: шаблон заведения. */
  templateId: uuid.nullable().default(null),
  photoFileIds: z.array(uuid).max(MAX_PHOTOS),
  /** Дата и время акта по поясу заведения; null — сейчас, а у правки — прежние. */
  when: z.object({ date: z.string(), time: z.string() }).nullable(),
  lines: z.array(lineSchema).min(1).max(100),
}).refine((v) => v.lines.length <= maxLines(v.kind), { message: "Слишком много позиций для одного акта" });
export type SaveStockActInput = z.input<typeof saveSchema>;

/**
 * Сохранить акт и отправить его в Quick Resto черновиком. Ответ отдаётся и когда отправка
 * не удалась (`status` = send_failed / send_unknown): акт у нас сохранён, дошлёт фоновый шаг.
 * Переработка не ждёт Quick Resto: 30 табаков пишутся до полуминуты, поэтому отправка и
 * проведение идут после ответа (`status` = saved), а список показывает «Проводится».
 */
export async function saveStockAct(input: SaveStockActInput) {
  return actionResult(async () => {
    const value = saveSchema.parse(input);
    const s = await scope(value.venueId);
    // Приготовление: позицию, которую не отправить в Quick Resto (не связана, нельзя
    // приготовить), не сохраняем — форма могла не дождаться расчёта состава. Не найденную или
    // архивную позицию отклонит база своим текстом.
    if (value.kind === "cooking") {
      // Каталог читается сервисным клиентом и отказ называет позицию — сначала право, как в
      // базе: создать — оформлять акты; править — ещё и ответственный (проводить).
      if (!canCreate(s, "cooking") && (!value.actId || !canPost(s, "cooking"))) throw new Error("Нет права оформлять акты");
      const catalog = await cookingCatalog(s.accountId, value.lines.map((l) => l.productId));
      if (!catalog) throw new Error(CATALOG_UNREADABLE);
      for (const l of value.lines) {
        const issue = catalog.issues.get(l.productId);
        const name = catalog.names.get(l.productId);
        if (issue && name) throw new Error(`${COOKING_ISSUE_TEXT[issue]}: «${name}»`);
      }
    }
    const timezone = await venueTimezone();
    const wrong = whenIssue(value.when, timezone, Date.now());
    if (wrong) throw new Error(wrong);
    const occurredAt = value.when && whenToMs(value.when, timezone);
    const saved = await s.db.rpc("stock_act_save", {
      p_venue: s.venueId,
      p_act: value.actId ?? null,
      p_revision: value.actId ? (value.revision ?? null) : 0,
      p_request_key: value.requestKey,
      p_kind: value.kind,
      p_comment: value.comment,
      p_lines: value.lines,
      p_reason: value.kind === "writeoff" ? value.reasonExternalId : null,
      p_template: value.kind === "processing" ? value.templateId : null,
      p_photos: value.photoFileIds,
      p_from_phone: await fromPhone(),
      p_occurred_at: occurredAt === null ? null : new Date(occurredAt).toISOString(),
    });
    if (saved.error) throw new Error(errorText(saved.error, "Не удалось сохранить акт"));
    const act = saved.data as { id: string; revision: number; status: string; repeated: boolean };

    if (value.kind === "processing") {
      after(() => runProcessing(s.accountId, s.venueId, act.id));
      return { id: act.id, revision: act.revision, status: "saved", repeated: act.repeated === true };
    }

    // Отправка идемпотентна: по уже отправленному акту Quick Resto не вызывается.
    let status = act.status;
    try {
      const deps = await createStockActDeps({ accountId: s.accountId, venueId: s.venueId, userDb: s.db, userId: s.user.id });
      const sent = await (value.actId ? syncStockActEdits : sendStockAct)(deps, act.id);
      status = sent.status;
    } catch (error) {
      console.error("[stock-acts] отправка в Quick Resto не удалась", error);
      const now = await s.db.from<{ status: string }>("stock_acts").select("status").eq("id", act.id).maybeSingle();
      status = now.data?.status ?? "send_failed";
    }
    return { id: act.id, revision: act.revision, status, repeated: act.repeated === true };
  }, "Не удалось сохранить акт");
}

/** Отправить и провести переработку после ответа формы; прерванное доведёт общий тик. */
async function runProcessing(accountId: string, venueId: string, actId: string) {
  try {
    await sendAndPostStockAct(await createAutopostDeps({ accountId, venueId }), actId);
  } catch (error) {
    console.error("[stock-acts] переработка не проведена:", error instanceof Error ? error.message : error);
  }
}

/** Загрузить фото позиции. `form`: поле `file`. Привязка к акту — в `saveStockAct`. */
export async function uploadStockActPhoto(form: FormData) {
  return actionResult(async () => {
    const s = await scope();
    if (!canCreate(s) && !canPost(s)) throw new Error("Нет права оформлять акты");
    const file = form.get("file");
    if (!(file instanceof File)) throw new Error("Выберите фотографию до 10 МБ");
    return storeStockActPhoto({ accountId: s.accountId, userId: s.user.id, file });
  }, "Не удалось загрузить фотографию");
}

/** Удалить акт до проведения: сначала база, потом черновики в Quick Resto (остаток уберёт фоновый шаг). */
export async function deleteStockAct(actId: string, revision: number) {
  return actionResult(async () => {
    uuid.parse(actId);
    revisionSchema.parse(revision);
    const s = await scope();
    await refusePaidSupply(s, actId);
    const r = await s.db.rpc("stock_act_delete", { p_act: actId, p_revision: revision });
    if (r.error) throw new Error(errorText(r.error, "Не удалось удалить акт"));
    return { removedInQuickResto: await removeDrafts(s, actId) };
  }, "Не удалось удалить акт");
}

/** Накладную, оплаченную в Quick Resto, не удаляют и не отклоняют: пропала бы отметка оплаты. */
async function refusePaidSupply(s: Scope, actId: string) {
  const row = await s.db.from<{ kind: string }>("stock_acts").select("kind").eq("id", actId).maybeSingle();
  if (row.data?.kind !== "supply") return;
  const deps = await createStockActDeps({ accountId: s.accountId, venueId: s.venueId, userDb: s.db, userId: s.user.id }).catch(() => null);
  if (deps && (await isSupplyPaidInQr(deps, actId))) throw new Error(SUPPLY_PAID_ERROR);
}

async function removeDrafts(s: Scope, actId: string): Promise<boolean> {
  try {
    const deps = await createStockActDeps({ accountId: s.accountId, venueId: s.venueId, userDb: s.db, userId: s.user.id });
    const out = await removeStockActDrafts(deps, actId);
    if (!out.ok) console.error("[stock-acts] черновики Quick Resto не убраны", out.error);
    return out.ok;
  } catch (error) {
    console.error("[stock-acts] черновики Quick Resto не убраны", error);
    return false;
  }
}

/** Повторить отправку в Quick Resto (кнопка «Отправить ещё раз» у автора или ответственного). */
export async function retrySendStockAct(actId: string) {
  return actionResult(async () => {
    uuid.parse(actId);
    const s = await scope();
    const row = await s.db
      .from<{ id: string; status: string; kind: ActKind; created_by: string | null }>("stock_acts")
      .select("id,status,kind,created_by")
      .eq("id", actId)
      .maybeSingle();
    if (row.error || !row.data) throw new Error("Акт не найден");
    // Видеть накладную может и тот, у кого только финансы: право — по виду акта, как в `stock_act_for_command`.
    const { kind, created_by } = row.data;
    if (!canPost(s, kind) && !(created_by === s.user.id && canCreate(s, kind)))
      throw new Error(kind === "supply" ? "Нет права вносить накладные" : "Нет права оформлять акты");
    if (!["saved", "send_failed", "send_unknown"].includes(row.data.status))
      throw new Error("Акт уже отправлен — обновите карточку");
    if (row.data.kind === "processing") {
      const deps = await createAutopostDeps({ accountId: s.accountId, venueId: s.venueId });
      const { sent, posted } = await sendAndPostStockAct(deps, actId);
      // Акт мог тем временем провести тик или отменить ответственный — отвечаем тем, что в базе.
      const now = await deps.db.loadAct(actId);
      return {
        status: now?.status ?? sent.status,
        error: posted && !posted.ok ? posted.error : (sent.error ?? null),
      };
    }
    const deps = await createStockActDeps({ accountId: s.accountId, venueId: s.venueId, userDb: s.db, userId: s.user.id });
    const sent = await sendStockAct(deps, actId);
    return { status: sent.status, error: sent.error ?? null };
  }, "Не удалось отправить акт в Quick Resto");
}

// ---------------------------------------------------------------------------
// Ответственный: отклонить, провести, отменить проведение
// ---------------------------------------------------------------------------

export async function rejectStockAct(actId: string, revision: number, reason: string) {
  return actionResult(async () => {
    uuid.parse(actId);
    revisionSchema.parse(revision);
    const s = await scope();
    requirePost(s);
    await refusePaidSupply(s, actId);
    const r = await s.db.rpc("stock_act_reject", { p_act: actId, p_revision: revision, p_reason: reason });
    if (r.error) throw new Error(errorText(r.error, "Не удалось отклонить акт"));
    return { removedInQuickResto: await removeDrafts(s, actId) };
  }, "Не удалось отклонить акт");
}

const payerSchema = z
  .object({ pool: z.enum(["shared", "department", "personal", "excluded"]), key: uuid.nullable() })
  .nullable();

/**
 * Провести акт. `payer` — выбор ответственного (только у списания; null — плательщик не
 * меняется). Его записывает команда начала проведения после своих проверок (право разносить,
 * ревизия, правка дошла до Quick Resto): отказ в проведении плательщика не меняет.
 */
export async function postStockActAction(
  actId: string,
  revision: number,
  payer: { pool: PayerPool; key: string | null } | null,
) {
  return actionResult(async (): Promise<{ shortages: Shortage[]; notice: string | null }> => {
    uuid.parse(actId);
    revisionSchema.parse(revision);
    const chosen = payerSchema.parse(payer);
    const s = await scope();
    await requirePostAct(s, actId);
    const deps = await createStockActDeps({ accountId: s.accountId, venueId: s.venueId, userDb: s.db, userId: s.user.id });
    const out = await postStockAct(deps, actId, revision, chosen);
    if (!out.ok) throw new Error(errorText(new Error(out.error), "Не удалось провести акт"));
    return { shortages: out.shortages, notice: out.notice };
  }, "Не удалось провести акт");
}

/**
 * Отменить проведение. Право проверяется здесь, заведение акта — в `unpostStockAct`
 * (`deps.scope`): Quick Resto меняется раньше команды базы.
 */
export async function unpostStockActAction(actId: string) {
  return actionResult(async () => {
    uuid.parse(actId);
    const s = await scope();
    await requirePostAct(s, actId);
    const deps = await createStockActDeps({ accountId: s.accountId, venueId: s.venueId, userDb: s.db, userId: s.user.id });
    const out = await unpostStockAct(deps, actId);
    if (!out.ok) throw new Error(errorText(new Error(out.error), "Не удалось отменить проведение"));
    return { ok: true as const };
  }, "Не удалось отменить проведение");
}

// ---------------------------------------------------------------------------
// Чтение карточек
// ---------------------------------------------------------------------------

type Named = { id: string; first_name: string | null; last_name: string | null; avatar_url: string | null };

async function loadCards(s: Scope, acts: RawAct[], withHint: boolean): Promise<StockActCard[]> {
  if (acts.length === 0) return [];
  const admin = asLooseDb(createAdminClient());
  const ids = acts.map((a) => a.id);
  const read = async <T>(table: string, cols: string, column: string, values: string[]): Promise<T[]> => {
    const out: T[] = [];
    for (const part of chunk(values, 100)) {
      // Строк у актов много (позиции, фото): постранично, иначе PostgREST обрежет на 1000.
      out.push(
        ...(await fetchAllRows<T>(() =>
          admin.from<T[]>(table).select(cols).eq("account_id", s.accountId).in(column, part),
        )),
      );
    }
    return out;
  };
  const [lines, photos, docs] = await Promise.all([
    read<RawLine>(
      "stock_act_lines",
      "id,act_id,position,product_id,product_name,unit_name,quantity,reason_external_id,role,store_external_id,amount_cents,vat_rate",
      "act_id",
      ids,
    ),
    read<RawPhoto>("stock_act_photos", "act_id,line_id,file_id,position", "act_id", ids),
    read<RawDoc>("stock_act_qr_docs", "act_id,qr_number,deleted", "act_id", ids),
  ]);

  const productIds = [...new Set(lines.map((l) => l.product_id))];
  const authorIds = [...new Set(acts.map((a) => a.created_by).filter((id): id is string => id !== null))];
  const withStore = new Set(acts.filter((a) => a.kind === "processing" || a.kind === "supply").map((a) => a.id));
  const storeIds = [
    ...new Set(
      lines.filter((l) => withStore.has(l.act_id) && l.store_external_id != null).map((l) => String(l.store_external_id)),
    ),
  ];
  const [products, authors, reasons, stores] = await Promise.all([
    read<{ id: string; kind: string; primary_image_file_id: string | null }>(
      "ingredients",
      "id,kind,primary_image_file_id",
      "id",
      productIds,
    ),
    (async () => {
      const out: Named[] = [];
      for (const part of chunk(authorIds, 100)) {
        const r = await admin.from<Named[]>("profiles").select("id,first_name,last_name,avatar_url").in("id", part);
        if (r.error) throw new Error("Не удалось загрузить акты");
        out.push(...(r.data ?? []));
      }
      return out;
    })(),
    admin
      .from<Array<{ external_id: number | string; title: string }>>("stock_discard_reasons")
      .select("external_id,title")
      .eq("account_id", s.accountId)
      .eq("venue_id", s.venueId),
    read<{ external_id: string; title: string | null }>("stores", "external_id,title", "external_id", storeIds),
  ]);
  if (reasons.error) throw new Error("Не удалось загрузить акты");

  const fileIds = [
    ...new Set([
      ...photos.map((p) => p.file_id),
      ...products.map((p) => p.primary_image_file_id).filter((x): x is string => !!x),
    ]),
  ];
  const files = await read<{ id: string; storage_path: string }>("account_files", "id,storage_path", "id", fileIds);
  const pathById = new Map(files.map((f) => [f.id, f.storage_path]));
  const fileUrls = new Map(
    files.map((f) => [
      f.id,
      mediaUrl("account-attachments", f.storage_path, {
        access: "admin",
        transform: { width: 800, resize: "contain" },
      }),
    ]),
  );
  const catalogPhotos = new Map<string, string>();
  const catalogPhotosFull = new Map<string, string>();
  for (const p of products) {
    const path = p.primary_image_file_id ? pathById.get(p.primary_image_file_id) : undefined;
    if (!path) continue;
    catalogPhotos.set(
      p.id,
      mediaUrl("account-attachments", path, {
        access: "admin",
        transform: { width: 200, height: 200, resize: "cover" },
      }),
    );
    catalogPhotosFull.set(
      p.id,
      mediaUrl("account-attachments", path, { access: "admin", transform: { width: 800, resize: "contain" } }),
    );
  }

  const hint = withHint ? await loadHintContext(s, admin, acts) : null;

  return buildStockActCards({
    acts,
    lines,
    photos,
    docs,
    authors: new Map(
      authors.map((a) => [
        a.id,
        {
          name: [a.first_name, a.last_name].filter(Boolean).join(" ").trim() || "Сотрудник",
          avatarUrl: avatarThumbUrl(a.avatar_url),
        },
      ]),
    ),
    reasons: new Map((reasons.data ?? []).map((r) => [Number(r.external_id), r.title])),
    stores: new Map(stores.map((x) => [Number(x.external_id), x.title ?? ""])),
    fileUrls,
    catalogPhotos,
    catalogPhotosFull,
    productKinds: new Map(products.map((p) => [p.id, p.kind])),
    hint,
  });
}

/** Правила «кто платит» из настроек списаний: те же списки причин, что у журнала. */
async function loadHintContext(s: Scope, admin: LooseDb, acts: RawAct[]) {
  const [source, versions] = await Promise.all([
    admin
      .from<{ config: { teamReasons?: string[]; masterReasons?: string[] } }>("stock_writeoff_sources")
      .select("config")
      .eq("account_id", s.accountId)
      .eq("venue_id", s.venueId)
      .maybeSingle(),
    admin
      .from<Array<{ version: number; valid_from: string; groups: unknown }>>("stock_deduction_rules")
      .select("version,valid_from,groups:config->groups")
      .eq("account_id", s.accountId)
      .eq("venue_id", s.venueId)
      .order("version", { ascending: false })
      .limit(500),
  ]);
  // Подсказка — не расчёт: что не прочиталось, просто не подсказывает.
  const ruleVersions: WriteoffSuggestionRuleVersion[] = versions.error
    ? []
    : (versions.data ?? []).map((v) => ({
        version: v.version,
        valid_from: v.valid_from,
        groups: Array.isArray(v.groups) ? (v.groups as WriteoffSuggestionRuleVersion["groups"]) : [],
      }));
  const asOf = acts.map((a) => a.occurred_at.slice(0, 10)).sort().at(-1) ?? new Date().toISOString().slice(0, 10);
  const departments = masterDepartmentIds(ruleVersions, asOf);
  return {
    rules: {
      teamReasons: source.data?.config?.teamReasons ?? [],
      masterReasons: source.data?.config?.masterReasons ?? [],
    },
    mastersDepartmentId: departments.length === 1 ? departments[0] : null,
  };
}

const ACT_COLUMNS =
  "id,kind,status,revision,created_by,occurred_at,created_at,from_phone,comment,payer_pool,payer_key,last_error,reject_reason,auto_post_by,template_id,template_name,supplier_external_id,supplier_name,supplier_number,send_hold";

/** Акты вида за месяц и кто смотрит — чтобы экран отличал «мои». */
export type StockActsMonth = { me: string; acts: StockActCard[] };

/**
 * Акты вида, оформленные за месяц заведения (`YYYY-MM`), новые сверху, кроме удалённых. Чьи —
 * решает RLS: тот, кто проводит, видит все, остальные — только свои.
 */
export async function loadStockActsMonth(venueId: string, kind: ActKind, month: string) {
  return actionResult(async (): Promise<StockActsMonth> => {
    kindSchema.parse(kind);
    const [year, number] = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).parse(month).split("-").map(Number);
    const s = await scope(venueId);
    if (!canCreate(s, kind) && !canPost(s, kind)) throw new Error("Нет доступа к актам");
    const timezone = await venueTimezone();
    const next = number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, "0")}`;
    const at = (m: string) => new Date(localTimestamp(`${m}-01`, 0, timezone)).toISOString();
    const acts = await fetchAllRows<RawAct>(() =>
      s.db
        .from<RawAct[]>("stock_acts")
        .select(ACT_COLUMNS)
        .eq("venue_id", s.venueId)
        .neq("status", "deleted")
        .eq("kind", kind)
        .gte("occurred_at", at(month))
        .lt("occurred_at", at(next))
        .order("occurred_at", { ascending: false }),
    );
    return { me: s.user.id, acts: await loadCards(s, acts, canPost(s, kind)) };
  }, "Не удалось загрузить акты");
}

/** Один акт карточкой; null — удалён или не виден человеку (решает RLS). */
export async function loadStockActCard(venueId: string, actId: string) {
  return actionResult(async (): Promise<StockActCard | null> => {
    const s = await scope(venueId);
    const r = await s.db
      .from<RawAct>("stock_acts")
      .select(ACT_COLUMNS)
      .eq("venue_id", s.venueId)
      .eq("id", uuid.parse(actId))
      .neq("status", "deleted")
      .maybeSingle();
    if (r.error) throw new Error("Не удалось загрузить акт");
    return r.data ? ((await loadCards(s, [r.data], false))[0] ?? null) : null;
  }, "Не удалось загрузить акт");
}

/** Сколько актов вида ждут проведения за всё время и когда оформлен самый старый. */
export async function loadPendingStockActs(venueId: string, kind: ActKind) {
  return actionResult(async (): Promise<PendingActs> => {
    kindSchema.parse(kind);
    const s = await scope(venueId);
    requirePost(s, kind);
    return readPendingActs(s.db, s.venueId, kind);
  }, "Не удалось загрузить акты");
}

/**
 * Что акт снимет со склада: «на складе сейчас → станет» по остаткам из его черновиков в Quick
 * Resto. У блюда, полуфабриката и модификатора решает «Метод списания» его карточки
 * (`withdraw.ts`): само блюдо или продукты по техкарте.
 * Только для непроведённого акта; без связи с Quick Resto — `unavailable` с причиной.
 */
export async function loadStockActStock(actId: string) {
  return actionResult(async (): Promise<StockActStock> => {
    uuid.parse(actId);
    const s = await scope();
    await requirePostAct(s, actId);
    const deps = await createStockActDeps({ accountId: s.accountId, venueId: s.venueId, userDb: s.db, userId: s.user.id });
    const act = await deps.db.loadAct(actId);
    if (!act || act.accountId !== s.accountId || act.venueId !== s.venueId) throw new Error("Акт не найден");
    if (act.status === "posted") return { kind: "unavailable", reason: "Акт уже проведён" };
    if (act.kind === "supply") return { kind: "unavailable", reason: "Накладная пополняет склад" };
    const docs = act.docs.filter((d) => !d.deleted && d.qrExternalId !== null);
    if (docs.length === 0) return { kind: "unavailable", reason: "Акт ещё не отправлен в Quick Resto" };
    try {
      const port = portForAct(deps, act);
      const read = await Promise.all(docs.map((d) => port.read(d.qrExternalId as number)));
      if (act.kind === "cooking") {
        if (read.some((r) => r.components === null || r.components === undefined))
          return { kind: "unavailable", reason: "Не удалось прочитать состав в Quick Resto — попробуйте ещё раз" };
        return { kind: "ready", lines: [], components: cookingLevels(act.stores, docs, read) };
      }
      const spent = act.lines.filter((l) => act.kind !== "processing" || l.role !== "in");
      const before = new Map(
        stockLevels(
          spent,
          docs.map((d, i) => ({
            storeExternalId: d.storeExternalId,
            reasonExternalId: d.reasonExternalId,
            // У переработки остаток интересен у ушедшего, строка результата — не позиция акта.
            items:
              act.kind === "processing" ? read[i].invoiceItems.filter((x) => itemRole(x) === "out") : read[i].invoiceItems,
          })),
        ).map((l) => [l.lineId, l.before]),
      );
      const sent = spent.flatMap((l) =>
        l.productExternalId === null || l.storeExternalId === null
          ? []
          : [{ ...l, productExternalId: l.productExternalId, storeExternalId: l.storeExternalId }],
      );
      return {
        kind: "ready",
        lines: withdrawals(
          sent.map((l) => ({
            id: l.id,
            productExternalId: l.productExternalId,
            storeExternalId: l.storeExternalId,
            name: l.productName,
            unitName: l.measureUnit.name,
            quantity: l.quantity,
            before: before.get(l.id) ?? null,
          })),
          await madeProducts(port, sent),
        ),
      };
    } catch (error) {
      return { kind: "unavailable", reason: qrErrorText(error) };
    }
  }, "Остаток не загрузился");
}

/**
 * Расход приготовления по документам: сколько спишется, на складе сейчас (`storeQuantity`
 * до проведения) и что останется, до 5 знаков (`round5`). Одна позиция в нескольких
 * документах одного склада — одна строка, расход суммируется; на разных складах — отдельные
 * строки с названием склада. Компонент без остатка в ответе Quick Resto не прячется: у него
 * только расход. Документ у приготовления один на склад; если их всё же два и остатки в них
 * разные — остаток неизвестен (только расход), а не первый попавшийся.
 */
function cookingLevels(
  stores: Map<number, string>,
  docs: Array<{ storeExternalId: number }>,
  read: Array<{ components?: Array<{ componentId: number; name: string; unitName: string | null; quantity: number; storeQuantity: number | null }> | null }>,
): StockActComponent[] {
  const rows = new Map<string, { storeId: number; componentId: number; name: string; unitName: string | null; before: number | null; spent: number }>();
  docs.forEach((d, i) => {
    for (const c of read[i].components ?? []) {
      const key = `${d.storeExternalId}:${c.componentId}`;
      const row = rows.get(key);
      if (!row) {
        rows.set(key, {
          storeId: d.storeExternalId,
          componentId: c.componentId,
          name: c.name,
          unitName: c.unitName,
          before: c.storeQuantity,
          spent: c.quantity,
        });
        continue;
      }
      row.spent += c.quantity;
      if (row.before !== c.storeQuantity) row.before = null;
    }
  });
  const storesOf = new Map<number, Set<number>>();
  for (const r of rows.values()) storesOf.set(r.componentId, (storesOf.get(r.componentId) ?? new Set()).add(r.storeId));
  return [...rows.values()].map((r) => {
    const where = (storesOf.get(r.componentId)?.size ?? 0) > 1 ? stores.get(r.storeId) : undefined;
    return {
      name: where ? `${r.name} (${where})` : r.name,
      unitName: r.unitName,
      quantity: round5(r.spent),
      before: r.before === null ? null : round5(r.before),
      after: r.before === null ? null : round5(r.before - r.spent),
    };
  });
}

/** Свои акты за последние 30 дней, новые сверху. */
export async function loadMyStockActs(venueId: string, kind: ActKind) {
  return actionResult(async (): Promise<StockActCard[]> => {
    kindSchema.parse(kind);
    const s = await scope(venueId);
    if (!canCreate(s, kind) && !canPost(s, kind)) throw new Error("Нет доступа к актам");
    const r = await s.db
      .from<RawAct[]>("stock_acts")
      .select(ACT_COLUMNS)
      .eq("venue_id", s.venueId)
      .eq("created_by", s.user.id)
      .eq("kind", kind)
      .gte("created_at", new Date(Date.now() - MY_ACTS_DAYS * 24 * 60 * 60_000).toISOString())
      .order("occurred_at", { ascending: false })
      .limit(100);
    if (r.error) throw new Error("Не удалось загрузить акты");
    return loadCards(s, r.data ?? [], false);
  }, "Не удалось загрузить акты");
}

// ---------------------------------------------------------------------------
// Форма: причины
// ---------------------------------------------------------------------------

export type ActFormReasonOption = { externalId: number; title: string; photoRequired: boolean };
export type ActFormOptions = {
  reasons: ActFormReasonOption[];
  /** Склад для актов задан: склад по умолчанию или хотя бы одно правило «категория → склад». */
  storeConfigured: boolean;
  /** Есть причины для формы (без них списание не оформить). */
  reasonsAvailable: boolean;
  /** Форма открыта на телефоне: фото и комментарий списания обязательны. */
  fromPhone: boolean;
  /** Проводит акты: сохранить и провести можно сразу из формы. */
  canPost: boolean;
  templates: ProcessingTemplateView[];
  timezone: string;
};

/**
 * Причины для формы: только видимые (не скрытые владельцем), списывающие со склада и не
 * удалённые в Quick Resto. И настроен ли склад: без него база не примет акт, и форма
 * говорит об этом сразу, а не после заполнения. Читается под RLS (право оформлять или
 * проводить акты).
 */
export async function loadActFormOptions(venueId: string, kind: ActKind) {
  return actionResult(async (): Promise<ActFormOptions> => {
    const s = await scope(venueId);
    if (!canCreate(s, kind) && !canPost(s, kind)) throw new Error("Нет доступа к актам");
    const [r, store] = await Promise.all([
      s.db
        .from<Array<{ external_id: number | string; title: string; photo_required: boolean }>>("stock_discard_reasons")
        .select("external_id,title,photo_required")
        .eq("venue_id", s.venueId)
        .eq("hidden", false)
        .eq("withdraw", true)
        .eq("deleted", false)
        .order("title"),
      s.db
        .from<{ default_store_external_id: number | string | null; category_rules: unknown; processing_templates: unknown }>("stock_store_rules")
        .select("default_store_external_id,category_rules,processing_templates")
        .eq("venue_id", s.venueId)
        .maybeSingle(),
    ]);
    if (r.error) throw new Error("Не удалось загрузить причины списания");
    if (store.error) throw new Error("Не удалось загрузить настройки склада");
    const reasons = (r.data ?? []).map((x) => ({
      externalId: Number(x.external_id),
      title: x.title,
      photoRequired: x.photo_required,
    }));
    const rules = store.data?.category_rules;
    return {
      reasons,
      storeConfigured:
        store.data?.default_store_external_id != null || (Array.isArray(rules) && rules.length > 0),
      reasonsAvailable: reasons.length > 0,
      fromPhone: await fromPhone(),
      canPost: canPost(s, kind),
      templates:
        kind === "processing" ? await templateViews(s.accountId, parseProcessingTemplates(store.data?.processing_templates)) : [],
      timezone: await venueTimezone(),
    };
  }, "Не удалось загрузить причины списания");
}

/** Шаблоны переработки для формы: склады и позиции результата — названиями. */
async function templateViews(accountId: string, templates: ProcessingTemplate[]): Promise<ProcessingTemplateView[]> {
  if (templates.length === 0) return [];
  const admin = asLooseDb(createAdminClient());
  const [stores, products] = await Promise.all([
    admin
      .from<Array<{ external_id: string; title: string | null }>>("stores")
      .select("external_id,title")
      .eq("account_id", accountId)
      .in("external_id", [...new Set(templates.flatMap((t) => [String(t.fromStore), String(t.toStore)]))]),
    admin
      .from<Array<{ id: string; name: string }>>("ingredients")
      .select("id,name")
      .eq("account_id", accountId)
      .in("id", [...new Set(templates.flatMap((t) => t.rules.map((r) => r.productId)))]),
  ]);
  if (stores.error || products.error) throw new Error("Не удалось загрузить шаблоны переработки");
  const store = new Map((stores.data ?? []).map((x) => [Number(x.external_id), x.title ?? ""]));
  const product = new Map((products.data ?? []).map((x) => [x.id, x.name]));
  return templates.map((t) => ({
    id: t.id,
    name: t.name,
    fromTitle: store.get(t.fromStore) ?? "Склад не найден",
    toTitle: store.get(t.toStore) ?? "Склад не найден",
    results: t.rules.map((r) => ({ category: r.category, name: product.get(r.productId) ?? "Позиция не найдена" })),
  }));
}

/**
 * Позиции шаблона переработки сразу списком — поиск по ним идёт на устройстве, без запроса на
 * каждую букву. Остаток склада «откуда» — из Quick Resto одним запросом; не ответил за
 * `STOCK_WAIT_MS` — позиции всё равно есть, без остатков (`stockError`).
 */
export async function loadProcessingProducts(venueId: string, templateId: string) {
  return actionResult(async (): Promise<ProcessingProducts> => {
    uuid.parse(templateId);
    const s = await scope(venueId);
    if (!canCreate(s, "processing") && !canPost(s, "processing")) throw new Error("Нет доступа к актам");
    const settings = await s.db
      .from<{ processing_templates: unknown }>("stock_store_rules")
      .select("processing_templates")
      .eq("venue_id", s.venueId)
      .maybeSingle();
    if (settings.error) throw new Error("Не удалось загрузить шаблон переработки");
    const template = parseProcessingTemplates(settings.data?.processing_templates).find((t) => t.id === templateId);
    if (!template) throw new Error("Шаблон переработки изменился — откройте форму заново");
    const admin = asLooseDb(createAdminClient());
    const stockRead = Promise.race([
      readStoreStock({ accountId: s.accountId, venueId: s.venueId, storeExternalId: template.fromStore }).then(
        (stock) => ({ stock, error: null }),
        (error: unknown) => ({ stock: null, error: qrErrorText(error) }),
      ),
      new Promise<{ stock: null; error: string }>((resolve) =>
        setTimeout(() => resolve({ stock: null, error: "Quick Resto не ответил вовремя" }), STOCK_WAIT_MS),
      ),
    ]);
    const rows = (
      await fetchAllRows<ProductRow & { external_id: string }>(() =>
        admin
          .from<Array<ProductRow & { external_id: string }>>("ingredients")
          .select("id,name,kind,measure_unit_name,group_id,primary_image_file_id,external_id")
          .eq("account_id", s.accountId)
          .eq("kind", "ingredient")
          .is("archived_at", null)
          .or(categoryFilter(template.rules.map((r) => r.category)))
          .order("name")
          .order("id"),
      )
    ).filter((p) => ruleFor(template.rules, p.name));
    const [options, { stock, error }] = await Promise.all([productOptions(s.accountId, rows), stockRead]);
    return {
      products: options.map((p, i) => ({ ...p, stock: stock ? (stock.get(Number(rows[i].external_id)) ?? 0) : null })),
      stockError: error,
    };
  }, "Не удалось загрузить позиции шаблона");
}

// ---------------------------------------------------------------------------
// Поиск позиции
// ---------------------------------------------------------------------------

type ProductRow = {
  id: string;
  name: string;
  kind: string;
  measure_unit_name: string | null;
  group_id: string | null;
  primary_image_file_id: string | null;
};

/** Позиции каталога для формы: группа и фото. */
async function productOptions(accountId: string, rows: ProductRow[]): Promise<ActProductOption[]> {
  if (rows.length === 0) return [];
  const admin = asLooseDb(createAdminClient());
  const groupIds = [...new Set(rows.map((p) => p.group_id).filter((x): x is string => !!x))];
  const fileIds = [...new Set(rows.map((p) => p.primary_image_file_id).filter((x): x is string => !!x))];
  // Каталог шаблона переработки — сотни позиций: длинный список id не влез бы в адрес запроса.
  const byIds = async <T,>(table: string, columns: string, ids: string[]): Promise<T[]> =>
    (
      await Promise.all(
        chunk(ids, 100).map((part) => admin.from<T[]>(table).select(columns).eq("account_id", accountId).in("id", part)),
      )
    ).flatMap((r) => r.data ?? []);
  const [groups, files] = await Promise.all([
    byIds<{ id: string; name: string }>("ingredient_groups", "id,name", groupIds),
    byIds<{ id: string; storage_path: string }>("account_files", "id,storage_path", fileIds),
  ]);
  const groupName = new Map(groups.map((g) => [g.id, g.name]));
  const path = new Map(files.map((f) => [f.id, f.storage_path]));
  return rows.map((p) => {
    const file = p.primary_image_file_id ? path.get(p.primary_image_file_id) : undefined;
    return {
      id: p.id,
      name: p.name,
      kind: p.kind,
      unitName: p.measure_unit_name,
      groupName: p.group_id ? (groupName.get(p.group_id) ?? null) : null,
      photoUrl: file
        ? mediaUrl("account-attachments", file, {
            access: "admin",
            transform: { width: 96, height: 96, resize: "cover" },
          })
        : null,
      photoFullUrl: file
        ? mediaUrl("account-attachments", file, { access: "admin", transform: { width: 800, resize: "contain" } })
        : null,
    };
  });
}

const PRODUCT_KINDS = { writeoff: WRITEOFF_PRODUCT_KINDS, cooking: COOKING_PRODUCT_KINDS, supply: SUPPLY_PRODUCT_KINDS } as const;

export async function loadActProducts(venueId: string, query: string, mode: "writeoff" | "cooking" | "supply" = "writeoff") {
  return actionResult(async (): Promise<ActProductOption[]> => {
    const s = await scope(venueId);
    if (!canCreate(s, mode) && !canPost(s, mode)) throw new Error("Нет доступа к актам");
    const text = z.string().max(200).parse(query);
    const filter = productSearchFilter(text);
    if (!filter) return [];
    const admin = asLooseDb(createAdminClient());
    // Берём с запасом: порядок по совпадению считается после запроса.
    const r = await admin
      .from<ProductRow[]>("ingredients")
      .select("id,name,kind,measure_unit_name,group_id,primary_image_file_id")
      .eq("account_id", s.accountId)
      .is("archived_at", null)
      .in("kind", [...PRODUCT_KINDS[mode]])
      .or(filter)
      .order("name")
      .limit(500);
    if (r.error) throw new Error("Не удалось найти позиции");
    const rows = rankProducts(r.data ?? [], text).slice(0, PRODUCT_SEARCH_LIMIT);
    return productOptions(s.accountId, rows);
  }, "Не удалось найти позиции");
}

// ---------------------------------------------------------------------------
// Приготовление: расчёт состава до сохранения
// ---------------------------------------------------------------------------

const previewSchema = z
  .array(z.object({ productId: uuid, quantity: z.number().positive().max(10000) }))
  .min(1)
  .max(50);

export type CookingPreviewLine = {
  productId: string;
  /** Почему строку нельзя отправить (нет техкарты, не связана с Quick Resto, нельзя приготовить); null — можно. */
  issue: CookingLineIssue | null;
  components: Array<{ name: string; unitName: string | null; quantity: number; storeQuantity: number | null }>;
};
export type CookingPreview =
  | { kind: "ready"; lines: CookingPreviewLine[] }
  /** `issues` — по порядку строк: отказы, известные без Quick Resto (не связана, нельзя приготовить). */
  | { kind: "unavailable"; reason: string; issues: Array<CookingLineIssue | null> };

/** Каталог позиций приготовления не прочитался. */
const CATALOG_UNREADABLE = "Не удалось проверить позиции — попробуйте ещё раз";

/**
 * Что из позиций можно отправить на приготовление, — по каталогу, без Quick Resto: отказ
 * строки (нельзя приготовить — не полуфабрикат или блюдо, в архиве или не найдена; не связана
 * с Quick Resto — нет id или класса), связь с Quick Resto для чтения техкарты и названия
 * найденных позиций. Одно правило для расчёта состава и сохранения. null — каталог не прочитался.
 */
async function cookingCatalog(accountId: string, productIds: string[]) {
  const ids = [...new Set(productIds)];
  const found = await asLooseDb(createAdminClient())
    .from<
      Array<{
        id: string;
        name: string;
        kind: string;
        external_id: string | number | null;
        class_name: string | null;
      }>
    >("ingredients")
    .select("id,name,kind,external_id,class_name:raw_payload->>className")
    .eq("account_id", accountId)
    .is("archived_at", null)
    .in("id", ids);
  if (found.error) return null;
  const byId = new Map((found.data ?? []).map((p) => [p.id, p]));
  const issues = new Map<string, CookingLineIssue>();
  const linked = new Map<string, { className: string; externalId: number }>();
  const names = new Map<string, string>();
  for (const id of ids) {
    const p = byId.get(id);
    if (p) names.set(id, p.name);
    if (!p || !COOKING_PRODUCT_KINDS.includes(p.kind)) {
      issues.set(id, "notCookable");
      continue;
    }
    const externalId = p.external_id === null ? NaN : Number(p.external_id);
    const className = productClassOf({
      productPayload: p.class_name ? { className: p.class_name } : null,
      productKind: p.kind,
    });
    if (!Number.isFinite(externalId) || !className) issues.set(id, "notLinked");
    else linked.set(id, { className, externalId });
  }
  return { issues, linked, names };
}

/**
 * Что израсходуется на приготовление: состав по техкарте Quick Resto и остаток каждого
 * компонента на складе сейчас. Ничего не сохраняет. Отказ по вводу или правам — ошибка
 * (форма покажет текст и не даст отправить); позиция, которую нельзя приготовить или которая
 * не связана с Quick Resto, — отказ своей строки; без связи с Quick Resto — `unavailable`
 * (отправить можно, расход посчитает Quick Resto).
 */
export async function previewCooking(
  venueId: string,
  lines: Array<{ productId: string; quantity: number }>,
) {
  return actionResult(async (): Promise<CookingPreview> => {
    const input = previewSchema.parse(lines);
    const s = await scope(venueId);
    if (!canCreate(s, "cooking") && !canPost(s, "cooking")) throw new Error("Нет доступа к актам");
    const catalog = await cookingCatalog(s.accountId, input.map((l) => l.productId));
    // Каталог не прочитался — как сбой Quick Resto: отправить можно, позиции проверит сохранение.
    if (!catalog) return { kind: "unavailable", reason: CATALOG_UNREADABLE, issues: input.map(() => null) };
    const { issues, linked } = catalog;
    // Сбой Quick Resto и техкарта, которую не разобрать (расход не посчитать), — `unavailable`.
    try {
      const cards = new Map<string, RouteCardRow[]>();
      if (linked.size > 0) {
        const deps = await createStockActDeps({ accountId: s.accountId, venueId: s.venueId, userDb: s.db, userId: s.user.id });
        const port = deps.portFor("cooking");
        await runWithConcurrency([...linked], 4, async ([id, p]) => {
          cards.set(id, parseRouteCardRows(await port.routeCard(p.className, p.externalId)));
        });
      }
      return {
        kind: "ready",
        lines: input.map((l) => {
          const rows = cards.get(l.productId) ?? [];
          const issue = issues.get(l.productId) ?? (rows.length === 0 ? "noTechCard" : null);
          return {
            productId: l.productId,
            issue,
            components: issue
              ? []
              : cookingComponents(rows, l.quantity).map((c) => ({
                  name: c.name,
                  unitName: c.unitName,
                  quantity: c.quantity,
                  storeQuantity: c.storeQuantity,
                })),
          };
        }),
      };
    } catch (error) {
      return {
        kind: "unavailable",
        reason: qrErrorText(error),
        issues: input.map((l) => issues.get(l.productId) ?? null),
      };
    }
  }, "Не удалось рассчитать состав");
}
