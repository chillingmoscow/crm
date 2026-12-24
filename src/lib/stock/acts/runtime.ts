import "server-only";

// Настоящие порты отправки и проведения актов: база (admin-клиент и команды под
// сессией пользователя), клиент Quick Resto под back-office сессией аккаунта, действия
// после проведения и шаг фонового тика. Логика — в send.ts / post.ts / reconcile.ts.

import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb, type LooseDb } from "@/lib/supabase/loose";
import { chunk } from "@/lib/supabase/fetch-all";
import { writeAuditEvent } from "@/lib/audit/write";
import { backOfficeTimeZoneParam } from "@/lib/inventory/act-date";
import {
  connectionPassword,
  getConnection,
  withBackOfficeSession,
  type QuickRestoConnection,
} from "@/app/(dashboard)/inventory/actions-shared";
import { autoRecalculateInventoryDeduction } from "@/app/(dashboard)/inventory/deduction-service";
import {
  createCookingInvoiceBackOffice,
  createCookingItemBackOffice,
  createDiscardInvoiceBackOffice,
  createProcessingInvoiceBackOffice,
  createProcessingItemBackOffice,
  listInvoicesByMarker,
  createDiscardItemBackOffice,
  findCookingByMarkerBackOffice,
  findDiscardsByMarkerBackOffice,
  findProcessingByMarkerBackOffice,
  listRouteCardBackOffice,
  listStoreStockBackOffice,
  preinitCookingNumberBackOffice,
  preinitDiscardNumberBackOffice,
  preinitProcessingNumberBackOffice,
  createIncomingInvoiceBackOffice,
  createIncomingItemBackOffice,
  findIncomingByMarkerBackOffice,
  preinitIncomingNumberBackOffice,
  processIncomingInvoiceBackOffice,
  readIncomingInvoiceBackOffice,
  removeIncomingInvoiceBackOffice,
  unprocessIncomingInvoiceBackOffice,
  processCookingInvoiceBackOffice,
  processDiscardInvoiceBackOffice,
  processProcessingInvoiceBackOffice,
  readCookingInvoiceBackOffice,
  readDiscardInvoiceBackOffice,
  readNomenclatureItemBackOffice,
  readProcessingInvoiceBackOffice,
  removeCookingInvoiceBackOffice,
  removeDiscardInvoiceBackOffice,
  removeProcessingInvoiceBackOffice,
  restoreDiscardSpecialBackOffice,
  unprocessCookingInvoiceBackOffice,
  unprocessDiscardInvoiceBackOffice,
  unprocessProcessingInvoiceBackOffice,
  updateDiscardCustomerBackOffice,
  updateIncomingPaymentBackOffice,
} from "@/lib/integrations/quickresto/client";
import { actAuditDetails } from "./audit-details";
import { cookingDocComponents } from "./cooking";
import type {
  ActCommands,
  ActFollowUp,
  ActSnapshot,
  ActStatus,
  MarkPostingResult,
  PayerPool,
  QrDoc,
  QrDocHeader,
  QrPort,
  ReconcileActBrief,
  ReconcileStore,
  StockActKind,
} from "./ports";
import type { PostDeps } from "./post";
import { reconcileStockActs, stockActsStepDeadline, type ReconcileSummary } from "./reconcile";
import {
  settleSupplyPayment,
  UNPAID,
  type PaymentDeps,
  type PendingPayment,
  type SupplyPaid,
} from "./supply-payment";

const DEFAULT_TIME_ZONE = "Europe/Moscow";
const LIVE_STATUSES: ActStatus[] = ["saved", "send_failed", "send_unknown", "pending", "posting"];
/** Виды актов, которые ходят в Quick Resto. */
const QR_KINDS: StockActKind[] = ["writeoff", "cooking", "processing", "supply"];
/** Удалённые/отклонённые акты смотрим не глубже окна поиска Quick Resto («30 дней»). */
const CLOSED_WINDOW_MS = 30 * 24 * 60 * 60_000;
/** Сколько актов заведения сверяется за тик. */
const ACTS_PER_VENUE = 200;

const num = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const time = (value: unknown): number => (typeof value === "string" ? Date.parse(value) : NaN);

// ---------------------------------------------------------------------------
// База
// ---------------------------------------------------------------------------

type ActRow = {
  id: string;
  account_id: string;
  venue_id: string;
  kind: string;
  status: ActStatus;
  revision: number;
  qr_synced_revision: number | null;
  comment: string | null;
  occurred_at: string;
  created_at: string;
  updated_at: string;
  payer_pool: PayerPool | null;
  payer_key: string | null;
  last_error: string | null;
  auto_post_by: string | null;
  supplier_external_id: string | null;
  supplier_name: string | null;
  supplier_number: string | null;
  send_hold: boolean;
};
type LineRow = {
  id: string;
  position: number;
  product_id: string;
  product_name: string;
  quantity: number | string;
  reason_external_id: number | string | null;
  store_external_id: number | string | null;
  role: "out" | "in";
  group_key: string | null;
  amount_cents: number | string | null;
  vat_rate: number | string | null;
};
type DocRow = {
  id: string;
  store_external_id: number | string;
  reason_external_id: number | string | null;
  qr_external_id: number | string | null;
  qr_number: string | null;
  group_key: string | null;
  processed: boolean;
  deleted: boolean;
};
type ProductRow = {
  id: string;
  external_id: string | null;
  kind: string;
  raw_payload: unknown;
  measure_unit_id: number | null;
  measure_unit_name: string | null;
  measure_unit_full_name: string | null;
  measure_unit_code: string | null;
};

const ACT_COLUMNS =
  "id,account_id,venue_id,kind,status,revision,qr_synced_revision,comment,occurred_at,created_at,updated_at,payer_pool,payer_key,last_error,auto_post_by,supplier_external_id,supplier_name,supplier_number,send_hold";

/** Поставщик накладной и ставки НДС из справочников: документу Quick Resto нужны их ссылки. */
async function loadSupplyParts(admin: LooseDb, a: ActRow): Promise<ActSnapshot["supply"]> {
  if (a.kind !== "supply" || a.supplier_external_id === null) return undefined;
  const [supplier, rates] = await Promise.all([
    admin
      .from<{ class_name: string }>("stock_suppliers")
      .select("class_name")
      .eq("account_id", a.account_id)
      .eq("external_id", a.supplier_external_id)
      .maybeSingle(),
    admin
      .from<Array<{ external_id: number | string; value: number | string }>>("stock_vat_rates")
      .select("external_id,value")
      .eq("account_id", a.account_id)
      .eq("deleted", false)
      .order("external_id", { ascending: false }),
  ]);
  if (supplier.error || rates.error) throw new Error("Не удалось загрузить накладную");
  return {
    supplierExternalId: a.supplier_external_id,
    supplierName: a.supplier_name ?? "",
    supplierClass: supplier.data?.class_name ?? null,
    number: a.supplier_number ?? "",
    vatIds: new Map((rates.data ?? []).map((r) => [Number(r.value), Number(r.external_id)] as const)),
  };
}

async function loadAct(admin: LooseDb, actId: string): Promise<ActSnapshot | null> {
  const act = await admin.from<ActRow>("stock_acts").select(ACT_COLUMNS).eq("id", actId).maybeSingle();
  if (act.error) throw new Error("Не удалось загрузить акт");
  const a = act.data;
  if (!a) return null;
  const [lines, docs] = await Promise.all([
    admin
      .from<LineRow[]>("stock_act_lines")
      .select("id,position,product_id,product_name,quantity,reason_external_id,store_external_id,role,group_key,amount_cents,vat_rate")
      .eq("account_id", a.account_id)
      .eq("act_id", a.id)
      .order("position"),
    admin
      .from<DocRow[]>("stock_act_qr_docs")
      .select("id,store_external_id,reason_external_id,qr_external_id,qr_number,group_key,processed,deleted")
      .eq("account_id", a.account_id)
      .eq("act_id", a.id),
  ]);
  if (lines.error || docs.error) throw new Error("Не удалось загрузить акт");
  const lineRows = lines.data ?? [];
  const docRows = docs.data ?? [];

  const productIds = [...new Set(lineRows.map((l) => l.product_id))];
  const reasonIds = [
    ...new Set(
      [...lineRows.map((l) => num(l.reason_external_id)), ...docRows.map((d) => num(d.reason_external_id))].filter(
        (id): id is number => id !== null,
      ),
    ),
  ];
  const storeIds = [
    ...new Set(
      [...lineRows.map((l) => num(l.store_external_id)), ...docRows.map((d) => num(d.store_external_id))].filter(
        (id): id is number => id !== null,
      ),
    ),
  ];
  const [products, reasons, stores, supply] = await Promise.all([
    productIds.length
      ? admin
          .from<ProductRow[]>("ingredients")
          .select(
            "id,external_id,kind,raw_payload,measure_unit_id,measure_unit_name,measure_unit_full_name,measure_unit_code",
          )
          .eq("account_id", a.account_id)
          .in("id", productIds)
      : Promise.resolve({ data: [] as ProductRow[], error: null }),
    reasonIds.length
      ? admin
          .from<Array<{ external_id: number | string; title: string; raw: unknown }>>("stock_discard_reasons")
          .select("external_id,title,raw")
          .eq("account_id", a.account_id)
          .eq("venue_id", a.venue_id)
          .in("external_id", reasonIds)
      : Promise.resolve({ data: [], error: null }),
    storeIds.length
      ? admin
          .from<Array<{ external_id: string; title: string | null }>>("stores")
          .select("external_id,title")
          .eq("account_id", a.account_id)
          .in("external_id", storeIds.map(String))
      : Promise.resolve({ data: [], error: null }),
    loadSupplyParts(admin, a),
  ]);
  if (products.error || reasons.error || stores.error) throw new Error("Не удалось загрузить акт");
  const productById = new Map((products.data ?? []).map((p) => [p.id, p]));

  return {
    id: a.id,
    accountId: a.account_id,
    venueId: a.venue_id,
    kind: a.kind,
    status: a.status,
    revision: a.revision,
    qrSyncedRevision: a.qr_synced_revision,
    comment: a.comment,
    occurredAt: time(a.occurred_at),
    createdAt: time(a.created_at),
    updatedAt: time(a.updated_at),
    payerPool: a.payer_pool,
    payerKey: a.payer_key,
    lastError: a.last_error,
    autoPost: a.auto_post_by !== null,
    supply,
    sendHold: a.send_hold,
    lines: lineRows.map((l) => {
      const p = productById.get(l.product_id);
      return {
        id: l.id,
        position: l.position,
        productId: l.product_id,
        productName: l.product_name,
        productExternalId: num(p?.external_id),
        productKind: p?.kind ?? "ingredient",
        productPayload: p?.raw_payload ?? null,
        measureUnit: {
          id: p?.measure_unit_id ?? null,
          name: p?.measure_unit_name ?? null,
          fullName: p?.measure_unit_full_name ?? null,
          code: p?.measure_unit_code ?? null,
        },
        quantity: Number(l.quantity),
        reasonExternalId: num(l.reason_external_id),
        storeExternalId: num(l.store_external_id),
        role: l.role,
        groupKey: l.group_key,
        amountCents: num(l.amount_cents),
        vatRate: num(l.vat_rate),
      };
    }),
    docs: docRows.map((d) => ({
      id: d.id,
      storeExternalId: Number(d.store_external_id),
      reasonExternalId: num(d.reason_external_id),
      qrExternalId: num(d.qr_external_id),
      qrNumber: d.qr_number,
      groupKey: d.group_key,
      processed: d.processed,
      deleted: d.deleted,
    })),
    reasons: new Map(
      (reasons.data ?? []).map((r) => [Number(r.external_id), { title: r.title, raw: r.raw }] as const),
    ),
    stores: new Map((stores.data ?? []).map((s) => [Number(s.external_id), s.title ?? ""] as const)),
  };
}

type BriefRow = {
  id: string;
  status: ActStatus;
  revision: number;
  qr_synced_revision: number | null;
  updated_at: string;
  auto_post_by: string | null;
  send_hold: boolean;
};
const BRIEF_COLUMNS = "id,status,revision,qr_synced_revision,updated_at,auto_post_by,send_hold";

/** Проведённые накладные, которые чтение Quick Resto видит непроведёнными или пропавшими. */
async function supplyRecheckIds(admin: LooseDb): Promise<string[]> {
  const r = await admin.rpc("stock_supply_recheck", {});
  if (r.error) throw new Error("Не удалось выбрать накладные для сверки");
  return Array.isArray(r.data) ? (r.data as string[]) : [];
}

/** Новая ревизия для служебного перехода: отметка синхронизации идёт вместе с ней (как в 526). */
function revisionPatch(act: ActSnapshot) {
  return {
    revision: act.revision + 1,
    qr_synced_revision: act.qrSyncedRevision === act.revision ? act.revision + 1 : act.qrSyncedRevision,
  };
}

export function createStockActsStore(admin: LooseDb, actorId: string | null = null): ReconcileStore {
  return {
    loadAct: (actId) => loadAct(admin, actId),

    async recordSend({ actId, docs, status, error, revision, hold }) {
      const r = await admin.rpc("stock_act_record_send", {
        p_act: actId,
        p_docs: docs,
        p_status: status,
        p_error: error,
        p_revision: revision,
        p_hold: hold ?? false,
      });
      if (r.error) throw new Error(r.error.message);
    },

    async markDocProcessed(docId) {
      const r = await admin.from("stock_act_qr_docs").update({ processed: true }).eq("id", docId).select("id");
      if (r.error || !Array.isArray(r.data) || r.data.length === 0)
        throw new Error("Не удалось отметить проведённый документ");
    },

    async markDocUnprocessed(docId) {
      const r = await admin.from("stock_act_qr_docs").update({ processed: false }).eq("id", docId).select("id");
      if (r.error || !Array.isArray(r.data) || r.data.length === 0) throw new Error("Не удалось начать отмену проведения");
    },

    async stopAutoPost(actId) {
      const r = await admin.from("stock_acts").update({ auto_post_by: null }).eq("id", actId);
      if (r.error) throw new Error("Не удалось начать отмену проведения");
    },

    async setLastError(actId, status, error) {
      const text = error.slice(0, 500);
      const before = await this.loadAct(actId);
      const r = await admin
        .from("stock_acts")
        .update({ last_error: text, updated_at: new Date().toISOString() })
        .eq("id", actId)
        .eq("status", status)
        .select("id");
      if (r.error) throw new Error("Не удалось записать ошибку проведения");
      // Повтор с той же ошибкой (переработку проводит тик) журнал не засоряет.
      if (!before || !Array.isArray(r.data) || r.data.length === 0 || before.lastError === text) return;
      await writeAuditEvent({
        accountId: before.accountId,
        venueId: before.venueId,
        userId: actorId,
        actionCode: "stock.acts.post_failed",
        entityType: "stock_act",
        entityId: actId,
        details: { ...actAuditDetails(before, await venueTimeZone(admin, before.venueId)), stage: status, error: text },
      });
    },

    async loadEmployee(accountId, employeeId) {
      const r = await admin
        .from<{ quickresto_id: number | string | null; name: string | null }>("payroll_employees")
        .select("quickresto_id,name")
        .eq("account_id", accountId)
        .eq("id", employeeId)
        .maybeSingle();
      if (r.error) throw new Error("Не удалось загрузить сотрудника");
      return r.data ? { quickrestoId: num(r.data.quickresto_id), name: r.data.name ?? "" } : null;
    },

    async listReconcileActs(venueId) {
      const live = await admin
        .from<BriefRow[]>("stock_acts")
        .select(BRIEF_COLUMNS)
        .eq("venue_id", venueId)
        .in("kind", QR_KINDS)
        .in("status", LIVE_STATUSES)
        .order("updated_at")
        .limit(ACTS_PER_VENUE);
      if (live.error) throw new Error("Не удалось загрузить акты для сверки");
      const closed = await admin
        .from<Array<BriefRow & { account_id: string }>>("stock_acts")
        .select(`account_id,${BRIEF_COLUMNS}`)
        .eq("venue_id", venueId)
        .in("status", ["rejected", "deleted"])
        .gte("updated_at", new Date(Date.now() - CLOSED_WINDOW_MS).toISOString())
        .order("updated_at")
        .limit(1000);
      if (closed.error) throw new Error("Не удалось загрузить акты для сверки");
      // «Проведён» с ошибкой — отмена проведения прошла не по всем документам.
      const postedWithError = await admin
        .from<BriefRow[]>("stock_acts")
        .select(BRIEF_COLUMNS)
        .eq("venue_id", venueId)
        .eq("status", "posted")
        .not("last_error", "is", null)
        .order("updated_at")
        .limit(ACTS_PER_VENUE);
      if (postedWithError.error) throw new Error("Не удалось загрузить акты для сверки");
      const recheckIds = await supplyRecheckIds(admin);
      const recheck = recheckIds.length
        ? await admin.from<BriefRow[]>("stock_acts").select(BRIEF_COLUMNS).eq("venue_id", venueId).in("id", recheckIds)
        : { data: [] as BriefRow[], error: null };
      if (recheck.error) throw new Error("Не удалось загрузить акты для сверки");
      const withOpenDocs = new Set<string>();
      for (const part of chunk(closed.data ?? [], 100)) {
        const docs = await admin
          .from<Array<{ act_id: string }>>("stock_act_qr_docs")
          .select("act_id")
          .eq("account_id", part[0].account_id)
          .eq("deleted", false)
          .in("act_id", part.map((a) => a.id));
        if (docs.error) throw new Error("Не удалось загрузить акты для сверки");
        for (const d of docs.data ?? []) withOpenDocs.add(d.act_id);
      }
      const brief = (a: BriefRow): ReconcileActBrief => ({
        id: a.id,
        status: a.status,
        revision: a.revision,
        qrSyncedRevision: a.qr_synced_revision,
        updatedAt: time(a.updated_at),
        autoPost: a.auto_post_by !== null,
        sendHold: a.send_hold,
      });
      return [
        ...(live.data ?? []).map(brief),
        ...(closed.data ?? []).filter((a) => withOpenDocs.has(a.id)).slice(0, ACTS_PER_VENUE).map(brief),
        ...(postedWithError.data ?? []).filter((a) => !recheckIds.includes(a.id)).map(brief),
        ...(recheck.data ?? []).map((a) => ({ ...brief(a), recheck: true })),
      ];
    },

    async markPostedFromQr(act) {
      const now = new Date().toISOString();
      const r = await admin
        .from("stock_acts")
        .update({
          status: "posted",
          posted_at: now,
          // Провели прямо в Quick Resto: проводившего у нас нет. Застрявшее «проводится»
          // сохраняет того, кто начал проведение.
          ...(act.status === "pending" ? { posted_by: null } : {}),
          last_error: null,
          updated_at: now,
          ...revisionPatch(act),
        })
        .eq("id", act.id)
        .eq("status", act.status)
        .eq("revision", act.revision)
        .select("id");
      if (r.error) throw new Error("Не удалось отметить акт проведённым");
      if (!Array.isArray(r.data) || r.data.length === 0) return false;
      await admin
        .from("stock_act_qr_docs")
        .update({ processed: true })
        .eq("account_id", act.accountId)
        .eq("act_id", act.id)
        .eq("deleted", false);
      await writeAuditEvent({
        accountId: act.accountId,
        venueId: act.venueId,
        userId: null,
        actionCode: "stock.acts.posted",
        entityType: "stock_act",
        entityId: act.id,
        details: {
          ...actAuditDetails(act, await venueTimeZone(admin, act.venueId)),
          source: "quickresto",
          qrExternalIds: act.docs.filter((d) => !d.deleted).map((d) => d.qrExternalId),
        },
      });
      return true;
    },

    async markDeletedFromQr(act) {
      const now = new Date().toISOString();
      const r = await admin
        .from("stock_acts")
        .update({ status: "deleted", updated_at: now, ...revisionPatch(act) })
        .eq("id", act.id)
        .eq("status", act.status)
        .eq("revision", act.revision)
        .select("id");
      if (r.error) throw new Error("Не удалось отметить акт удалённым");
      if (!Array.isArray(r.data) || r.data.length === 0) return false;
      await admin
        .from("stock_act_qr_docs")
        .update({ deleted: true })
        .eq("account_id", act.accountId)
        .eq("act_id", act.id);
      await writeAuditEvent({
        accountId: act.accountId,
        venueId: act.venueId,
        userId: null,
        actionCode: "stock.acts.deleted",
        entityType: "stock_act",
        entityId: act.id,
        details: {
          ...actAuditDetails(act, await venueTimeZone(admin, act.venueId)),
          source: "quickresto",
          qrExternalIds: act.docs.filter((d) => !d.deleted).map((d) => d.qrExternalId),
        },
      });
      return true;
    },

    async markUnpostedFromQr(act) {
      const now = new Date().toISOString();
      const r = await admin
        .from("stock_acts")
        .update({
          status: "pending",
          posted_by: null,
          posted_at: null,
          last_error: null,
          updated_at: now,
          ...revisionPatch(act),
        })
        .eq("id", act.id)
        .eq("status", "posted")
        .eq("revision", act.revision)
        .select("id");
      if (r.error) throw new Error("Не удалось вернуть акт в «Ждёт проведения»");
      if (!Array.isArray(r.data) || r.data.length === 0) return false;
      await admin
        .from("stock_act_qr_docs")
        .update({ processed: false })
        .eq("account_id", act.accountId)
        .eq("act_id", act.id)
        .eq("deleted", false);
      await writeAuditEvent({
        accountId: act.accountId,
        venueId: act.venueId,
        userId: null,
        actionCode: "stock.acts.unposted",
        entityType: "stock_act",
        entityId: act.id,
        details: {
          ...actAuditDetails(act, await venueTimeZone(admin, act.venueId)),
          from: "posted",
          source: "quickresto",
        },
      });
      return true;
    },

    async clearLastError(act) {
      const r = await admin
        .from("stock_acts")
        // Свежее чтения Quick Resto: повторно накладную не перепроверяем.
        .update({ last_error: null, updated_at: new Date().toISOString() })
        .eq("id", act.id)
        .eq("status", act.status)
        .eq("revision", act.revision)
        .select("id");
      if (r.error) throw new Error("Не удалось снять ошибку акта");
      return Array.isArray(r.data) && r.data.length > 0;
    },

    async markDocsGoneInQr(act, docIds) {
      // Сначала акт (с проверкой, что он не изменился), потом документы: иначе при
      // гонке документ отметился бы удалённым у акта, который уже проводят.
      const r = await admin
        .from("stock_acts")
        .update({ qr_synced_revision: null })
        .eq("id", act.id)
        .eq("status", "pending")
        .eq("revision", act.revision)
        .select("id");
      if (r.error) throw new Error("Не удалось отметить удалённые документы");
      if (!Array.isArray(r.data) || r.data.length === 0) return false;
      const d = await admin
        .from("stock_act_qr_docs")
        .update({ deleted: true })
        .eq("account_id", act.accountId)
        .eq("act_id", act.id)
        .in("id", docIds);
      if (d.error) throw new Error("Не удалось отметить удалённые документы");
      const gone = act.docs.filter((doc) => docIds.includes(doc.id));
      await writeAuditEvent({
        accountId: act.accountId,
        venueId: act.venueId,
        userId: null,
        actionCode: "stock.acts.updated",
        entityType: "stock_act",
        entityId: act.id,
        details: {
          ...actAuditDetails(act, await venueTimeZone(admin, act.venueId), gone),
          source: "quickresto",
          qrExternalIds: gone.map((doc) => doc.qrExternalId),
        },
      });
      return true;
    },
  };
}

/** Команды проведения под сессией пользователя (права и журнал — в базе, миграция 526). */
export function stockActCommands(userDb: LooseDb): ActCommands {
  const call = async (fn: string, args: Record<string, unknown>) => {
    const r = await userDb.rpc(fn, args);
    if (r.error) throw new Error(r.error.message);
    return r.data;
  };
  return {
    async markPosting(actId, revision, payer) {
      return (await call("stock_act_mark_posting", {
        p_act: actId,
        p_revision: revision,
        p_pool: payer?.pool ?? null,
        p_key: payer ? payer.key : null,
      })) as MarkPostingResult;
    },
    async markPosted(actId) {
      await call("stock_act_mark_posted", { p_act: actId });
    },
    async markUnposted(actId) {
      await call("stock_act_mark_unposted", { p_act: actId });
    },
    async checkUnpost(actId) {
      await call("stock_supply_unpost_check", { p_act: actId });
    },
  };
}

/**
 * Команды проведения переработки, которая проводится сама (533): сервер от имени того, кто её
 * сохранил. Право проверено при сохранении — без него акт не получил бы метку.
 */
export function autopostCommands(admin: LooseDb): ActCommands {
  const call = async (fn: string, args: Record<string, unknown>) => {
    const r = await admin.rpc(fn, args);
    if (r.error) throw new Error(r.error.message);
    return r.data;
  };
  return {
    async markPosting(actId, revision) {
      return (await call("stock_act_autopost_begin", { p_act: actId, p_revision: revision })) as MarkPostingResult;
    },
    async markPosted(actId) {
      await call("stock_act_autopost_finish", { p_act: actId });
    },
    async markUnposted() {
      throw new Error("Проведение отменяет ответственный");
    },
  };
}

// ---------------------------------------------------------------------------
// Quick Resto
// ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60_000;
/** Глубина, на которую поиск back-office надёжен (его окно — 30 дней). */
const RECENT_SEARCH_MS = 28 * DAY_MS;

const COOKING_API = {
  preinit: preinitCookingNumberBackOffice,
  create: createCookingInvoiceBackOffice,
  createItem: createCookingItemBackOffice,
  read: async (input: Parameters<typeof readCookingInvoiceBackOffice>[0]): Promise<QrDoc> => {
    const doc = await readCookingInvoiceBackOffice(input);
    // Неразобранный расход — null: чтение (отправка, сверка, отмена) не ломается, а
    // проведение откажет «не удалось проверить состав».
    return { ...doc, components: cookingDocComponents(doc.components) };
  },
  find: findCookingByMarkerBackOffice,
  process: processCookingInvoiceBackOffice,
  unprocess: unprocessCookingInvoiceBackOffice,
  remove: removeCookingInvoiceBackOffice,
};
const PROCESSING_API: typeof COOKING_API = {
  preinit: preinitProcessingNumberBackOffice,
  create: createProcessingInvoiceBackOffice,
  createItem: createProcessingItemBackOffice,
  read: readProcessingInvoiceBackOffice,
  find: findProcessingByMarkerBackOffice,
  process: processProcessingInvoiceBackOffice,
  unprocess: unprocessProcessingInvoiceBackOffice,
  remove: removeProcessingInvoiceBackOffice,
};

const SUPPLY_API: typeof COOKING_API = {
  preinit: preinitIncomingNumberBackOffice,
  create: createIncomingInvoiceBackOffice,
  createItem: createIncomingItemBackOffice,
  read: readIncomingInvoiceBackOffice,
  find: findIncomingByMarkerBackOffice,
  process: processIncomingInvoiceBackOffice,
  unprocess: unprocessIncomingInvoiceBackOffice,
  remove: removeIncomingInvoiceBackOffice,
};
const API_BY_KIND = { cooking: COOKING_API, processing: PROCESSING_API, supply: SUPPLY_API };

/**
 * Клиент Quick Resto для актов одного вида (`kind`) одного аккаунта; пояс — заведения
 * акта. `updateCustomer` и `restoreSpecial` есть только у списания. Карточку товара и техкарту
 * читают все.
 */
export function createStockActsQrPort(input: {
  connection: QuickRestoConnection;
  admin: LooseDb;
  timeZone: string;
  kind: StockActKind;
}): QrPort {
  const { connection, admin, timeZone, kind } = input;
  const base = { layerName: connection.login, baseUrl: connection.backoffice_base_url };
  const tz = () => backOfficeTimeZoneParam(Date.now(), timeZone);
  // Чтения можно повторить после сбоя сети; записи — нет (исход сверяется отдельно).
  const read = <T>(run: (authorization: string) => Promise<T>) =>
    withBackOfficeSession({ connection, admin, run, retryTransient: true });
  const write = <T>(run: (authorization: string) => Promise<T>) => withBackOfficeSession({ connection, admin, run });
  const readProduct: QrPort["readProduct"] = (className, id) =>
    read((authorization) => readNomenclatureItemBackOffice({ ...base, authorization, className, id }));

  // Back-office ищет только по последним 30 дням; более ранние даты читаем публичным списком.
  // Отрезки перекрываются на день: граница «30 дней» у Quick Resto не точная.
  const findByDates = async (
    marker: string,
    since: number,
    till: number,
    recent: () => Promise<QrDocHeader[]>,
  ): Promise<QrDocHeader[]> => {
    const border = Date.now() - RECENT_SEARCH_MS;
    const found = new Map<number, QrDocHeader>();
    if (since < border + DAY_MS) {
      const older = await listInvoicesByMarker({
        layerName: connection.login,
        login: connection.login,
        password: connectionPassword(connection),
        kind,
        marker,
        from: since,
        to: Math.min(till, border + DAY_MS),
      });
      for (const doc of older) found.set(doc.id, doc);
    }
    if (till >= border) for (const doc of await recent()) found.set(doc.id, doc);
    return [...found.values()];
  };

  const routeCard: QrPort["routeCard"] = (productClassName, productId) =>
    read((authorization) =>
      listRouteCardBackOffice({ ...base, authorization, timeZoneOffset: tz(), productClassName, productId }),
    );

  // Приготовление, переработка и накладная: одинаковый набор вызовов, корреспондента нет.
  if (kind !== "writeoff") {
    const api = API_BY_KIND[kind];
    const onlyWriteoff = async (): Promise<never> => {
      throw new Error("Только для списания");
    };
    return {
      preinitNumber: () => read((authorization) => api.preinit({ ...base, authorization })),
      create: (body) => write((authorization) => api.create({ ...base, authorization, timeZoneOffset: tz(), body })),
      createItem: (documentId, body) =>
        write((authorization) => api.createItem({ ...base, authorization, timeZoneOffset: tz(), documentId, body })),
      read: (documentId) =>
        read((authorization) => api.read({ ...base, authorization, timeZoneOffset: tz(), documentId })),
      findByMarker: (marker, since, till) =>
        findByDates(marker, since, till, () =>
          read((authorization) => api.find({ ...base, authorization, timeZoneOffset: tz(), marker, since })),
        ),
      updateCustomer: onlyWriteoff,
      restoreSpecial: onlyWriteoff,
      setPayment: async (document, payment) => {
        if (kind !== "supply") throw new Error("Оплату отмечают только у накладной");
        await write((authorization) =>
          updateIncomingPaymentBackOffice({ ...base, authorization, timeZoneOffset: tz(), document, payment }),
        );
      },
      process: async (documentId) => {
        await write((authorization) => api.process({ ...base, authorization, timeZoneOffset: tz(), documentId }));
      },
      unprocess: async (documentId) => {
        await write((authorization) => api.unprocess({ ...base, authorization, timeZoneOffset: tz(), documentId }));
      },
      remove: async (document) => {
        await write((authorization) => api.remove({ ...base, authorization, timeZoneOffset: tz(), document }));
      },
      readProduct,
      routeCard,
    };
  }

  return {
    preinitNumber: () => read((authorization) => preinitDiscardNumberBackOffice({ ...base, authorization })),
    create: (body) =>
      write((authorization) => createDiscardInvoiceBackOffice({ ...base, authorization, timeZoneOffset: tz(), body })),
    createItem: (documentId, body) =>
      write((authorization) =>
        createDiscardItemBackOffice({ ...base, authorization, timeZoneOffset: tz(), documentId, body }),
      ),
    read: (documentId) =>
      read((authorization) => readDiscardInvoiceBackOffice({ ...base, authorization, timeZoneOffset: tz(), documentId })),
    findByMarker: (marker, since, till) =>
      findByDates(marker, since, till, () =>
        read((authorization) =>
          findDiscardsByMarkerBackOffice({ ...base, authorization, timeZoneOffset: tz(), marker, since }),
        ),
      ),
    updateCustomer: (document, employee) =>
      write((authorization) =>
        updateDiscardCustomerBackOffice({ ...base, authorization, timeZoneOffset: tz(), document, employee }),
      ),
    restoreSpecial: (document, reason) =>
      write((authorization) =>
        restoreDiscardSpecialBackOffice({ ...base, authorization, timeZoneOffset: tz(), document, reason }),
      ),
    setPayment: async () => {
      throw new Error("Оплату отмечают только у накладной");
    },
    process: async (documentId) => {
      await write((authorization) =>
        processDiscardInvoiceBackOffice({ ...base, authorization, timeZoneOffset: tz(), documentId }),
      );
    },
    unprocess: async (documentId) => {
      await write((authorization) =>
        unprocessDiscardInvoiceBackOffice({ ...base, authorization, timeZoneOffset: tz(), documentId }),
      );
    },
    remove: async (document) => {
      await write((authorization) =>
        removeDiscardInvoiceBackOffice({ ...base, authorization, timeZoneOffset: tz(), document }),
      );
    },
    readProduct,
    routeCard,
  };
}

/** Порты всех видов одного аккаунта и заведения: `SendDeps.portFor`. */
function stockActsQrPorts(input: {
  connection: QuickRestoConnection;
  admin: LooseDb;
  timeZone: string;
}): (kind: StockActKind) => QrPort {
  const ports: Record<StockActKind, QrPort> = {
    writeoff: createStockActsQrPort({ ...input, kind: "writeoff" }),
    cooking: createStockActsQrPort({ ...input, kind: "cooking" }),
    processing: createStockActsQrPort({ ...input, kind: "processing" }),
    supply: createStockActsQrPort({ ...input, kind: "supply" }),
  };
  return (kind) => ports[kind];
}

/** Клиент, у которого любой вызов — понятный отказ: отправка запишет «Не отправлен». */
function unavailableQrPort(message: string): QrPort {
  const fail = async (): Promise<never> => {
    throw new Error(message);
  };
  return {
    preinitNumber: fail,
    create: fail,
    createItem: fail,
    read: fail,
    findByMarker: fail,
    updateCustomer: fail,
    restoreSpecial: fail,
    setPayment: fail,
    process: fail,
    unprocess: fail,
    remove: fail,
    readProduct: fail,
    routeCard: fail,
  };
}

async function venueTimeZone(admin: LooseDb, venueId: string): Promise<string> {
  const r = await admin.from<{ timezone: string | null }>("venues").select("timezone").eq("id", venueId).maybeSingle();
  return r.data?.timezone || DEFAULT_TIME_ZONE;
}

// ---------------------------------------------------------------------------
// После проведения
// ---------------------------------------------------------------------------

/**
 * Обновить журнал «Списаний»: источник заведения встаёт в расписание сейчас, и
 * ближайший тик (`stock_schedule_writeoffs`) ставит в очередь текущий месяц (и прошлый
 * в первые три дня). Тот же путь, что ежедневное обновление; ручной запрос месяца
 * (`stock_request_writeoff_month`) требует прав пользователя на синхронизацию.
 */
export async function requestWriteoffMonthRefresh(
  admin: LooseDb,
  accountId: string,
  venueId: string,
  dates: number[],
) {
  const r = await admin
    .from("stock_writeoff_sources")
    .update({ next_sync_at: new Date().toISOString() })
    .eq("account_id", accountId)
    .eq("venue_id", venueId)
    .eq("enabled", true);
  if (r.error) throw new Error("Не удалось запросить обновление журнала списаний");
  // Прошлые месяцы расписание не трогает: акт задним числом ставит свой месяц сам (532).
  for (const date of dates) {
    const month = await admin.rpc("stock_writeoff_refresh_at", { p_venue: venueId, p_at: new Date(date).toISOString() });
    if (month.error) throw new Error("Не удалось запросить обновление журнала списаний");
  }
}

/**
 * После проведения: журнал «Списаний» обновляется всегда; пересчёт удержания
 * (как после ручного «Кто платит», выключен без INVENTORY_DEDUCTION_AUTOPOST) — только
 * если есть плательщик и вызов идёт из действия пользователя (`recalc`): пересчёту нужна
 * его сессия. Пересчёт находит акт в зеркале журнала; сразу после первого проведения
 * акта там ещё нет — тогда пересчитывать нечего.
 */
export function stockActsFollowUp(input: { admin: LooseDb; recalc: boolean }): ActFollowUp {
  return {
    // Отмена проведения, удаление черновиков: журнал и расчёт удержания догоняют Quick Resto.
    refreshJournal: (scope, dates) => requestWriteoffMonthRefresh(input.admin, scope.accountId, scope.venueId, dates),
    refreshSupplies: async (scope) => {
      const r = await input.admin.rpc("stock_supply_refresh", { p_venue: scope.venueId });
      if (r.error) throw new Error(r.error.message);
    },
    async afterPosted(info) {
      await requestWriteoffMonthRefresh(input.admin, info.accountId, info.venueId, [info.occurredAt]);
      if (!input.recalc || !info.payerPool || info.qrExternalIds.length === 0) return null;
      // Все документы акта — одного дня, значит одного месяца: пересчёт один.
      return autoRecalculateInventoryDeduction({
        kind: "writeoff",
        venueId: info.venueId,
        externalId: info.qrExternalIds[0],
      });
    },
  };
}

/**
 * Всё для отправки и проведения из действия пользователя. `userDb` — клиент сессии:
 * команды проведения проверяют права в базе. Отмену проведения вызывающий открывает
 * только с правом «Проводить акты» (Quick Resto меняется раньше команды базы).
 */
export async function createStockActDeps(input: {
  accountId: string;
  venueId: string;
  userDb: LooseDb;
  /** Кто действует — автор записи журнала о сбое проведения; без него «Система». */
  userId?: string;
}): Promise<PostDeps> {
  const admin = asLooseDb(createAdminClient());
  const connection = await getConnection(input.accountId);
  return {
    db: createStockActsStore(admin, input.userId ?? null),
    // Без подключения акт сохраняется у нас и получает «Не отправлен в Quick Resto».
    portFor: connection
      ? stockActsQrPorts({ connection, admin, timeZone: await venueTimeZone(admin, input.venueId) })
      : () => unavailableQrPort("Подключение к Quick Resto не настроено"),
    commands: stockActCommands(input.userDb),
    now: () => Date.now(),
    scope: { accountId: input.accountId, venueId: input.venueId },
    followUp: stockActsFollowUp({ admin, recalc: true }),
  };
}

/** Момент из базы («…Z») → мс; пусто — null. */
const stampMs = (value: unknown): number | null => {
  const ms = time(value);
  return Number.isFinite(ms) ? ms : null;
};
export type PaidJson = { id?: string; paid?: boolean; paidAt?: string | null; accountId?: number | null; accountTitle?: string | null; at?: string };
export const paidFromJson = (p: PaidJson): SupplyPaid => ({
  paid: p.paid === true,
  paidAt: stampMs(p.paidAt),
  accountId: num(p.accountId),
  accountTitle: p.accountTitle ?? null,
});
export const pendingFromJson = (p: PaidJson | null): PendingPayment | null =>
  p && { ...paidFromJson(p), id: p.id ?? "", at: stampMs(p.at) ?? 0 };

/**
 * Отметка оплаты накладной. Намерение пишет сессия пользователя (`begin` проверяет право), подтверждённое —
 * сервер: к тому времени Quick Resto уже изменён, и потерянное право не должно оставить нас без записи.
 */
function supplyPaymentDeps(input: {
  admin: LooseDb;
  connection: QuickRestoConnection;
  timezone: string;
  venueId: string;
  qrId: number;
  userId: string | null;
  /** Что знали о накладной до чтения Quick Resto (`stock_supply_payment_target`). */
  seen: string | null;
  begin: PaymentDeps["begin"];
}): PaymentDeps {
  return {
    port: createStockActsQrPort({ connection: input.connection, admin: input.admin, timeZone: input.timezone, kind: "supply" }),
    begin: input.begin,
    finish: async (state, intent, own) => {
      const r = await input.admin.rpc("stock_supply_payment_finish", {
        p_venue: input.venueId,
        p_qr: input.qrId,
        p_state: { ...state, paidAt: state.paidAt === null ? null : new Date(state.paidAt).toISOString() },
        p_intent: intent,
        p_own: own,
        p_seen: input.seen,
        p_user: input.userId,
      });
      if (r.error) throw new Error(r.error.message);
    },
    timezone: input.timezone,
    now: () => Date.now(),
  };
}

/** То же для действия пользователя; `rowId` — строка списка накладных. */
export async function createSupplyPaymentDeps(input: {
  accountId: string;
  venueId: string;
  userDb: LooseDb;
  userId: string;
  rowId: string;
  qrId: number;
  seen: string | null;
  timezone: string;
}): Promise<PaymentDeps> {
  const connection = await getConnection(input.accountId);
  if (!connection) throw new Error("Подключение к Quick Resto не настроено");
  return supplyPaymentDeps({
    ...input,
    admin: asLooseDb(createAdminClient()),
    connection,
    begin: async (wanted) => {
      const r = await input.userDb.rpc("stock_supply_payment_begin", {
        p_venue: input.venueId,
        p_row: input.rowId,
        p_paid: wanted.paid,
        p_paid_at: wanted.paidAt === null ? null : new Date(wanted.paidAt).toISOString(),
        p_account: wanted.accountId,
      });
      if (r.error) throw new Error(r.error.message);
      return String(r.data);
    },
  });
}

/** Отметки оплаты, исход которых не узнали сразу: перечитать накладную и записать, что получилось. */
async function runSupplyPaymentChecks(admin: LooseDb, deadline: number): Promise<number> {
  const r = await admin.rpc("stock_supply_payment_pending", {});
  if (r.error) throw new Error(`Не удалось выбрать отметки оплаты: ${r.error.message}`);
  let errors = 0;
  for (const row of (r.data ?? []) as Array<{ account_id: string; venue_id: string; qr_id: number; pending: PaidJson }>) {
    if (Date.now() >= deadline) break;
    try {
      const connection = await getConnection(row.account_id);
      if (!connection) continue;
      const qrId = Number(row.qr_id);
      const deps = supplyPaymentDeps({
        admin,
        connection,
        timezone: await venueTimeZone(admin, row.venue_id),
        venueId: row.venue_id,
        qrId,
        userId: null,
        seen: null,
        begin: async () => "",
      });
      await settleSupplyPayment(deps, { qrId, known: UNPAID, pending: pendingFromJson(row.pending) });
    } catch (error) {
      errors += 1;
      console.error("[supplies] проверка отметки оплаты:", error instanceof Error ? error.message : error);
    }
  }
  return errors;
}

/** То же для переработки: проводит сам акт — серверными командами, без пользователя. */
export async function createAutopostDeps(input: { accountId: string; venueId: string }): Promise<PostDeps> {
  const admin = asLooseDb(createAdminClient());
  return { ...(await createStockActDeps({ ...input, userDb: admin })), commands: autopostCommands(admin) };
}

/** Остатки склада сейчас: внешний id товара → остаток в его единице. */
export async function readStoreStock(input: {
  accountId: string;
  venueId: string;
  storeExternalId: number;
}): Promise<Map<number, number>> {
  const admin = asLooseDb(createAdminClient());
  const [connection, timeZone] = await Promise.all([getConnection(input.accountId), venueTimeZone(admin, input.venueId)]);
  if (!connection) throw new Error("Подключение к Quick Resto не настроено");
  return withBackOfficeSession({
    connection,
    admin,
    retryTransient: true,
    run: (authorization) =>
      listStoreStockBackOffice({
        layerName: connection.login,
        baseUrl: connection.backoffice_base_url,
        authorization,
        timeZoneOffset: backOfficeTimeZoneParam(Date.now(), timeZone),
        storeExternalId: input.storeExternalId,
      }),
  });
}

// ---------------------------------------------------------------------------
// Шаг тика
// ---------------------------------------------------------------------------

export type StockActsStepSummary = ReconcileSummary & { venues: number; venueErrors: number };

/**
 * Шаг тика `/api/cron/sales-shifts`: сверка, досылка и уборка черновиков по всем
 * заведениям, где есть акты в работе. Бюджет — от начала шага
 * (`STOCK_ACTS_STEP_BUDGET_MS`): после него новые акты не начинаются. Сбой заведения
 * не останавливает остальные.
 */
export async function runStockActsStep(): Promise<StockActsStepSummary> {
  const input = { deadline: stockActsStepDeadline(Date.now()) };
  const total: StockActsStepSummary = {
    venues: 0,
    venueErrors: 0,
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
  const admin = asLooseDb(createAdminClient());
  const live = await admin
    .from<Array<{ account_id: string; venue_id: string }>>("stock_acts")
    .select("account_id,venue_id")
    .in("kind", QR_KINDS)
    .in("status", LIVE_STATUSES)
    .limit(1000);
  const closed = await admin
    .from<Array<{ account_id: string; venue_id: string }>>("stock_acts")
    .select("account_id,venue_id")
    .in("status", ["rejected", "deleted"])
    .gte("updated_at", new Date(Date.now() - CLOSED_WINDOW_MS).toISOString())
    .limit(1000);
  const postedWithError = await admin
    .from<Array<{ account_id: string; venue_id: string }>>("stock_acts")
    .select("account_id,venue_id")
    .eq("status", "posted")
    .not("last_error", "is", null)
    .limit(1000);
  const recheckIds = await supplyRecheckIds(admin);
  const recheck = recheckIds.length
    ? await admin.from<Array<{ account_id: string; venue_id: string }>>("stock_acts").select("account_id,venue_id").in("id", recheckIds)
    : { data: [], error: null };
  if (live.error || closed.error || postedWithError.error || recheck.error) throw new Error("Не удалось выбрать акты для сверки");
  const venues = new Map<string, string>();
  for (const row of [...(live.data ?? []), ...(closed.data ?? []), ...(postedWithError.data ?? []), ...(recheck.data ?? [])])
    venues.set(row.venue_id, row.account_id);

  const connections = new Map<string, QuickRestoConnection | null>();
  const store = createStockActsStore(admin);
  const followUp = stockActsFollowUp({ admin, recalc: false });
  for (const [venueId, accountId] of venues) {
    if (Date.now() >= input.deadline) break;
    try {
      if (!connections.has(accountId)) connections.set(accountId, await getConnection(accountId));
      const connection = connections.get(accountId);
      if (!connection) continue;
      total.venues += 1;
      const summary = await reconcileStockActs({
        db: store,
        portFor: stockActsQrPorts({ connection, admin, timeZone: await venueTimeZone(admin, venueId) }),
        now: () => Date.now(),
        scope: { accountId, venueId },
        deadline: input.deadline,
        followUp,
        autopost: autopostCommands(admin),
      });
      for (const key of ["checked", "posted", "unposted", "deleted", "sent", "sendFailed", "removed", "errors", "deferred"] as const)
        total[key] += summary[key];
    } catch (error) {
      total.venueErrors += 1;
      console.error(`[stock-acts] заведение ${venueId}:`, error instanceof Error ? error.message : error);
    }
  }
  try {
    total.errors += await runSupplyPaymentChecks(admin, input.deadline);
  } catch (error) {
    total.errors += 1;
    console.error("[supplies] отметки оплаты:", error instanceof Error ? error.message : error);
  }
  return total;
}
