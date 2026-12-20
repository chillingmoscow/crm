import { notFound, redirect } from "next/navigation";
import { cache } from "react";

import { createAdminClient } from "@/lib/supabase/admin";
import {
  createClient,
  getCachedActiveAccountId,
  getCachedPermissions,
  getCachedUser,
} from "@/lib/supabase/server";
import { asLooseDb } from "@/lib/supabase/loose";

import { ProfilePageFrame } from "@/components/shared/page-frame";
import { canFillInventoryAct, getDeleteLockReason } from "@/lib/inventory/act-status";
import { isActCreationActive, type ActCreationJobState } from "@/lib/inventory/act-creation-job";
import { formatDayMonth } from "@/lib/format/date";

import { readOverviewOpen } from "@/lib/ui/overview-pref-server";
import { OVERVIEW_KEYS } from "@/lib/ui/overview-pref";
import { ActOverviewProvider } from "./_components/act-overview-context";
import { DocumentActHeader } from "./_components/document-act-header";

type DocumentBasicsRow = {
  id: string;
  account_id: string;
  document_number: string;
  status: string;
  recount_of_document_id: string | null;
  processed: boolean;
  results_has_line_amounts: boolean;
  assigned_to: string | null;
  reviewer_id: string | null;
  store_id: string | null;
  venue_id: string | null;
  results_reopened_after_processed: boolean;
  results_snapshot_at: string | null;
  // Нужны форме заполнения: она читала ту же строку своим запросом только
  // из-за этих пяти колонок. Одна строка, пять колонок — дешевле лишнего
  // round-trip'а.
  base_last_update_date: string | null;
  synced_at: string | null;
  last_returned_at: string | null;
  recount_count: number | null;
  archived_at: string | null;
  invoice_date: string | null;
};

type StoreTitleRow = { title: string };

/**
 * Per-request кеш на базовые поля акта. Layout и дочерние page.tsx
 * оба вызывают этот loader; React.cache гарантирует один реальный
 * запрос к БД на render-pass.
 */
export const getCachedInventoryDocumentBasics = cache(async (id: string, accountId: string) => {
  const admin = asLooseDb(createAdminClient());
  const { data, error } = await admin
    .from<DocumentBasicsRow>("documents")
    .select(
      "id, account_id, document_number, status, processed, results_has_line_amounts, assigned_to, reviewer_id, store_id, venue_id, results_reopened_after_processed, recount_of_document_id, results_snapshot_at, base_last_update_date, synced_at, last_returned_at, recount_count, archived_at, invoice_date",
    )
    .eq("id", id)
    .eq("account_id", accountId)
    .maybeSingle();
  if (error) return null;
  return data ?? null;
});

export const getCachedStoreTitle = cache(async (storeId: string) => {
  const admin = asLooseDb(createAdminClient());
  const { data } = await admin
    .from<StoreTitleRow>("stores")
    .select("title")
    .eq("id", storeId)
    .maybeSingle();
  return data?.title ?? null;
});

/** Часовой пояс заведения акта: дата акта — момент времени, день считаем в нём. */
export const getCachedVenueTimezone = cache(async (venueId: string) => {
  const admin = asLooseDb(createAdminClient());
  const { data } = await admin
    .from<{ timezone: string | null }>("venues")
    .select("timezone")
    .eq("id", venueId)
    .maybeSingle();
  return data?.timezone ?? null;
});

/**
 * Общий layout страниц одного акта инвентаризации:
 *   /documents/inventory/[id]           — Форма
 *   /documents/inventory/[id]/results   — Итоги
 *   /documents/inventory/[id]/history   — Журнал
 *   /documents/inventory/[id]/danger    — Опасная зона
 *
 * Загружает базовые поля акта + permissions + контекст для шапки
 * (название склада, количество позиций). Дочерние page.tsx делают
 * свою конкретную работу.
 */
export default async function InventoryDocumentLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const supabase = await createClient();

  // Права — одним кэшированным списком (list_my_permissions) вместо семи
  // отдельных has_permission. Кэш живёт на весь RSC-рендер, поэтому вложенные
  // страницы переиспользуют тот же вызов, а не делают свои.
  const [user, accountId, permissions, { data: activeVenueId }] = await Promise.all([
    getCachedUser(),
    getCachedActiveAccountId(),
    getCachedPermissions(),
    supabase.rpc("get_active_venue_id"),
  ]);
  const canView = permissions.includes("inventory.view_documents");
  const canFill = permissions.includes("inventory.fill_assigned_documents");
  const canViewResults = permissions.includes("inventory.view_results");
  const canManage = permissions.includes("inventory.manage_documents");
  const canViewAllVenues = permissions.includes("inventory.view_all_venues");
  const canManageStores = permissions.includes("inventory.manage_stores");
  const canRecountDocuments = permissions.includes("inventory.recount_documents");

  if (!user) redirect("/login");
  if (!accountId) redirect("/dashboard");

  const document = await getCachedInventoryDocumentBasics(id, accountId as string);
  if (!document) notFound();

  const isAssignedToMe = document.assigned_to === user.id;
  const isReviewerMe = document.reviewer_id === user.id;
  const canSeeAct =
    canView ||
    canViewResults ||
    (canFill && isAssignedToMe) ||
    (Boolean(canRecountDocuments) && isReviewerMe);
  // Venue-scope: зеркало documents_select (миграции 195 + 210). Страницы акта
  // читают через admin-клиент (RLS не применяется), поэтому venue-ограничение
  // дублируем здесь — иначе venue-ограниченный юзер открывает любой акт
  // аккаунта по прямому URL (список через RLS уже скоупится). Ветка
  // проверяющего (reviewer_id + recount_documents) добавлена в 210: назначенный
  // проверяющий видит акт даже в чужом заведении.
  const venueOk =
    Boolean(canViewAllVenues) ||
    (document.venue_id != null && document.venue_id === activeVenueId) ||
    (document.venue_id == null && Boolean(canManageStores)) ||
    (isAssignedToMe && Boolean(canFill)) ||
    (isReviewerMe && Boolean(canRecountDocuments));
  if (!canSeeAct || !venueOk) redirect("/documents/inventory");

  const [storeTitle, venueTimezone] = await Promise.all([
    document.store_id ? getCachedStoreTitle(document.store_id) : Promise.resolve(null),
    document.venue_id ? getCachedVenueTimezone(document.venue_id) : Promise.resolve(null),
  ]);

  // Вкладка «Форма»: зритель актов или тот, кто может заполнять этот акт
  // (исполнитель, проверяющий, управляющий — canFillInventoryAct).
  const showFillingTab =
    Boolean(canView) ||
    canFillInventoryAct({
      permissions,
      userId: user.id,
      assignedTo: document.assigned_to,
      reviewerId: document.reviewer_id,
    });
  // Итоги: право view_results ИЛИ назначенный исполнитель — но таб показываем
  // только после ПРОВЕДЕНИЯ акта (в процессе заполнения линейный сотрудник
  // итоги не видит; страница результатов зеркалит это ограничение).
  const showResultsTab =
    Boolean(canViewResults) || (isAssignedToMe && Boolean(canFill) && document.processed);

  // ready_for_review: workflow завершён заполнителем, ожидает менеджера —
  // итоги уже посчитаны Quick Resto, ему есть на что посмотреть перед
  // финализацией. results_blocked — итоги нужны для разбора.
  const resultsAvailable =
    document.processed ||
    document.results_has_line_amounts ||
    document.status === "results_blocked" ||
    document.status === "ready_for_review";

  // Акт пересчёта помечаем в шапке ссылкой на исходный акт.
  const { data: parentDoc } = document.recount_of_document_id
    ? await asLooseDb(createAdminClient())
        .from<{ id: string; document_number: string }>("documents")
        .select("id, document_number")
        .eq("id", document.recount_of_document_id)
        .eq("account_id", document.account_id)
        .maybeSingle()
    : { data: null };
  const recountParent = parentDoc?.id
    ? { id: parentDoc.id, documentNumber: parentDoc.document_number }
    : null;

  // «Опасная зона» — только когда удаление сейчас доступно: вкладку, где
  // ничего нельзя сделать, не показываем (design-system § «Опасная зона»).
  // Пока акт создаётся (позиции досылаются в фоне), удалить его нельзя.
  const canDelete =
    Boolean(canManage) &&
    getDeleteLockReason({
      status: document.status,
      resultsSnapshotAt: document.results_snapshot_at,
    }) === null &&
    !(await isDocumentBeingCreated(document.account_id, document.id));

  const overviewOpen = await readOverviewOpen(OVERVIEW_KEYS.inventoryAct);

  return (
    <ProfilePageFrame>
      <ActOverviewProvider initialOpen={overviewOpen}>
      <DocumentActHeader
        documentId={document.id}
        documentNumber={document.document_number}
        status={document.status}
        storeTitle={storeTitle}
        invoiceDate={formatDayMonth(document.invoice_date, new Date(), venueTimezone ?? undefined)}
        canFill={showFillingTab}
        canViewResults={showResultsTab}
        // Журнал гейтим настоящим view_results: history/page.tsx редиректит без
        // него, а read-only исполнителю (showResultsTab по assigned+processed)
        // журнал не положен — иначе таб «Журнал» отбрасывал бы обратно (Codex P2).
        canViewJournal={Boolean(canViewResults)}
        canDelete={canDelete}
        resultsAvailable={resultsAvailable}
        reopenedAfterProcessed={document.results_reopened_after_processed}
        recountParent={recountParent}
      />
      {children}
      </ActOverviewProvider>
    </ProfilePageFrame>
  );
}

/** Позиции акта ещё досылаются в фоне (задание миграции 411). */
async function isDocumentBeingCreated(accountId: string, documentId: string): Promise<boolean> {
  const { data } = await asLooseDb(createAdminClient())
    .from<{ state: ActCreationJobState; attempts: number; lease_until: string | null }>("inventory_act_creation_jobs")
    .select("state, attempts, lease_until")
    .eq("account_id", accountId)
    .eq("document_id", documentId)
    .maybeSingle();
  return isActCreationActive(data);
}
