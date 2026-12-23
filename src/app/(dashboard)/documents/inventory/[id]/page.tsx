import { notFound, redirect } from "next/navigation";

import { createAdminClient } from "@/lib/supabase/admin";
import {
  getCachedActiveAccountId,
  getCachedPermissions,
  getCachedUser,
} from "@/lib/supabase/server";
import { asLooseDb } from "@/lib/supabase/loose";
import { chunk } from "@/lib/supabase/fetch-all";
import { mediaUrl } from "@/lib/storage/media";
import { canFillInventoryAct } from "@/lib/inventory/act-status";
import {
  actCreationProgressText,
  isActCreationActive,
  type ActCreationJobState,
} from "@/lib/inventory/act-creation-job";
import { getCachedInventoryDocumentBasics, getCachedStoreTitle } from "./layout";
import { InventoryDocumentEditor } from "./_components/document-editor";

type InventoryDocumentItemRow = {
  id: string;
  ingredient_id: string | null;
  product_name: string;
  article: string | null;
  barcode: string | null;
  measure_unit_name: string | null;
  actual_amount: number | null;
  submitted_amount: number | null;
  sort_order: number;
  needs_recount: boolean | null;
  recount_note: string | null;
};

type InventoryProductImageRow = {
  id: string;
  kind: string;
  primary_image_file_id: string | null;
  group_id: string | null;
};

type AccountFilePathRow = {
  id: string;
  storage_path: string;
};

type InventoryProductGroupRow = {
  id: string;
  name: string;
  parent_group_id: string | null;
};

function buildGroupPaths(groups: InventoryProductGroupRow[]) {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const childrenByParentId = new Map<string | null, InventoryProductGroupRow[]>();

  for (const group of groups) {
    const parentId = group.parent_group_id && byId.has(group.parent_group_id) ? group.parent_group_id : null;
    const children = childrenByParentId.get(parentId) ?? [];
    children.push(group);
    childrenByParentId.set(parentId, children);
  }

  for (const children of childrenByParentId.values()) {
    children.sort((left, right) => left.name.localeCompare(right.name, "ru"));
  }

  const ordered: Array<{ group: InventoryProductGroupRow; depth: number; path: string }> = [];
  const pathById = new Map<string, string>();
  const visited = new Set<string>();

  function walk(parentId: string | null, depth: number, parentPath: string[]) {
    for (const group of childrenByParentId.get(parentId) ?? []) {
      if (visited.has(group.id)) continue;
      visited.add(group.id);
      const pathParts = [...parentPath, group.name];
      const path = pathParts.join(" / ");
      pathById.set(group.id, path);
      ordered.push({ group, depth, path });
      walk(group.id, depth + 1, pathParts);
    }
  }

  walk(null, 0, []);
  for (const group of groups.sort((left, right) => left.name.localeCompare(right.name, "ru"))) {
    if (visited.has(group.id)) continue;
    const path = group.name;
    pathById.set(group.id, path);
    ordered.push({ group, depth: 0, path });
  }

  return { ordered, pathById, byId };
}

function groupsUsedByDocument(
  orderedGroups: Array<{ group: InventoryProductGroupRow; depth: number; path: string }>,
  byId: Map<string, InventoryProductGroupRow>,
  productById: Map<string, InventoryProductImageRow>,
  items: InventoryDocumentItemRow[]
) {
  const allowed = new Set<string>();

  for (const item of items) {
    const groupId = item.ingredient_id
      ? productById.get(item.ingredient_id)?.group_id ?? null
      : null;
    let currentId = groupId;
    const guard = new Set<string>();
    while (currentId && !guard.has(currentId)) {
      guard.add(currentId);
      allowed.add(currentId);
      currentId = byId.get(currentId)?.parent_group_id ?? null;
    }
  }

  return orderedGroups.filter(({ group }) => allowed.has(group.id));
}

/*
 * Фото позиций отдаются постоянными адресами (`mediaUrl`), а не подписанными
 * ссылками. Раньше ссылка жила 12 часов, чтобы фото внизу длинного акта
 * открывались до конца смены (loading="lazy"); постоянному адресу срок не
 * нужен, а браузер держит фото месяц.
 */

export default async function InventoryDocumentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const admin = asLooseDb(createAdminClient());

  // Те же кэшированные вызовы, что и в layout над этой страницей: аккаунт,
  // пользователь и список прав читаются один раз на весь рендер, а не
  // повторно на каждом уровне дерева.
  const [accountId, user, permissions] = await Promise.all([
    getCachedActiveAccountId(),
    getCachedUser(),
    getCachedPermissions(),
  ]);
  const canView = permissions.includes("inventory.view_documents");
  const canFill = permissions.includes("inventory.fill_assigned_documents");

  if (!user) redirect("/login");
  if (!accountId || (!canView && !canFill && !permissions.includes("inventory.recount_documents")))
    redirect("/dashboard");

  // Ту же строку акта уже прочитал layout и положил в React.cache — свой
  // запрос здесь был вторым чтением одной записи за рендер.
  const document = await getCachedInventoryDocumentBasics(id, accountId);

  if (!document) notFound();
  // Акт удалён в Quick Resto (авто-архив) — скрыт из списка; закрываем и прямой
  // доступ по URL/закладке, чтобы нельзя было редактировать мёртвый акт.
  if (document.archived_at) redirect("/documents/inventory");
  // Кто может заполнять форму — та же проверка, что у отправки акта
  // (submitInventoryDocumentDraft): управляющий актами, исполнитель или
  // проверяющий акта. Остальные видят форму только для чтения, иначе ввод
  // трёхсот значений заканчивался бы отказом на «Завершить».
  const canFillDocument = canFillInventoryAct({
    permissions,
    userId: user.id,
    assignedTo: document.assigned_to,
    reviewerId: document.reviewer_id,
  });
  if (!canView && !canFillDocument) redirect("/documents/inventory");

  // Позиции ещё досылаются в фоне — форму не открываем до конца задания.
  const { data: creationJob } = await admin
    .from<{ state: ActCreationJobState; attempts: number; done: number; total: number; lease_until: string | null }>(
      "inventory_act_creation_jobs",
    )
    .select("state, attempts, done, total, lease_until")
    .eq("account_id", accountId)
    .eq("document_id", document.id)
    .maybeSingle();
  const creation = isActCreationActive(creationJob) && creationJob
    ? { progress: actCreationProgressText({ ...creationJob, error: null }) }
    : null;

  const [{ data: store }, { data: itemsRaw }, { data: groupsRaw }] = await Promise.all([
    // Название склада тоже уже в кэше layout'а.
    document.store_id
      ? getCachedStoreTitle(document.store_id).then((title) => ({ data: title ? { title } : null }))
      : Promise.resolve({ data: null }),
    admin
      .from<InventoryDocumentItemRow[]>("document_items")
      .select("id, ingredient_id, product_name, article, barcode, measure_unit_name, actual_amount, submitted_amount, sort_order, needs_recount, recount_note")
      .eq("document_id", document.id)
      .order("sort_order"),
    admin
      .from<InventoryProductGroupRow[]>("ingredient_groups")
      .select("id, name, parent_group_id")
      .eq("account_id", accountId),
  ]);

  const items = itemsRaw ?? [];
  const productIds = items.map((item) => item.ingredient_id).filter((productId): productId is string => Boolean(productId));
  const imageByProductId = new Map<string, string | null>();
  const productById = new Map<string, InventoryProductImageRow>();
  const {
    ordered: orderedGroups,
    pathById: groupPathById,
    byId: groupById,
  } = buildGroupPaths(groupsRaw ?? []);

  if (productIds.length > 0) {
    const { data: products } = await admin
      .from<InventoryProductImageRow[]>("ingredients")
      .select("id, kind, primary_image_file_id, group_id")
      .eq("account_id", accountId)
      .in("id", productIds);
    const productRows = products ?? [];
    for (const product of productRows) {
      productById.set(product.id, product);
    }
    const fileIds = productRows
      .map((product) => product.primary_image_file_id)
      .filter((fileId): fileId is string => Boolean(fileId));
    const filePathById = new Map<string, string>();
    // id режем на части: в акте бывают сотни позиций с фото, а список id в
    // `.in(...)` уходит в URL запроса.
    for (const ids of chunk(Array.from(new Set(fileIds)), 150)) {
      const { data: files } = await admin
        .from<AccountFilePathRow[]>("account_files")
        .select("id, storage_path")
        .eq("account_id", accountId)
        .in("id", ids);
      for (const file of files ?? []) {
        filePathById.set(file.id, file.storage_path);
      }
    }

    for (const product of productRows) {
      const path = product.primary_image_file_id ? filePathById.get(product.primary_image_file_id) : null;
      // Постоянный адрес: фото позиций браузер держит месяц и не качает
      // заново на каждом открытии акта. Доступ к акту проверен выше.
      imageByProductId.set(
        product.id,
        path ? mediaUrl("account-attachments", path, { access: "admin" }) : null,
      );
    }
  }

  return (
    <InventoryDocumentEditor
      canFill={canFillDocument && !creation}
      creation={creation}
      currentUserId={user.id}
      document={{
        id: document.id,
        documentNumber: document.document_number,
        storeTitle: store?.title ?? null,
        status: document.status,
        processed: document.processed,
        // prefillFromActual: actual_amount = реальные числа исполнителя для
        // актов, которые уже считали (review / recount / проведён). Для свежего
        // черновика первого счёта (synced / assigned / in_progress без
        // возвратов) actual_amount = QR-нули — fallback подавлен (см.
        // editorInitialValue). Иначе форма «100% заполнена нулями», а при
        // проверке/пересчёте не видно реально введённого (regression #478).
        prefillFromActual: !(
          document.status === "synced" ||
          document.status === "assigned" ||
          (document.status === "in_progress" && (document.recount_count ?? 0) === 0)
        ),
        baseLastUpdateDate: document.base_last_update_date ?? null,
        // syncedAt + lastReturnedAt — для editor hydration: draft до любого
        // из этих timestamp'ов = stale (см. document-editor.tsx draft-stale).
        syncedAt: document.synced_at ?? null,
        lastReturnedAt: document.last_returned_at ?? null,
        recountCount: document.recount_count ?? 0,
        assignedTo: document.assigned_to,
      }}
      groups={groupsUsedByDocument(orderedGroups, groupById, productById, items).map(({ group, depth, path }) => ({
        id: group.id,
        name: group.name,
        parentGroupId: group.parent_group_id,
        depth,
        path,
      }))}
      items={items.map((item) => ({
        id: item.id,
        productName: item.product_name,
        article: item.article,
        barcode: item.barcode,
        measureUnitName: item.measure_unit_name,
        actualAmount: item.actual_amount,
        submittedAmount: item.submitted_amount,
        needsRecount: Boolean(item.needs_recount),
        recountNote: item.recount_note ?? null,
        imageUrl: item.ingredient_id ? imageByProductId.get(item.ingredient_id) ?? null : null,
        kind: item.ingredient_id ? productById.get(item.ingredient_id)?.kind ?? null : null,
        groupId: item.ingredient_id ? productById.get(item.ingredient_id)?.group_id ?? null : null,
        groupPath: item.ingredient_id
          ? groupPathById.get(productById.get(item.ingredient_id)?.group_id ?? "") ?? null
          : null,
      }))}
    />
  );
}
