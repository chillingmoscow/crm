import "server-only";

import { getConnection } from "@/app/(dashboard)/inventory/actions-shared";
import { mediaUrl } from "@/lib/storage/media";
import { cookingComponents, parseRouteCardRows } from "@/lib/stock/acts/cooking";
import { createStockActDeps } from "@/lib/stock/acts/runtime";
import { productClassOf } from "@/lib/stock/acts/send";
import { createAdminClient } from "@/lib/supabase/admin";
import { chunk, fetchAllRows } from "@/lib/supabase/fetch-all";
import { asLooseDb } from "@/lib/supabase/loose";

/** Компонент техкарты на одну единицу позиции (порция, килограмм, литр). */
export type CompositionLine = {
  key: number;
  name: string;
  unitName: string | null;
  quantity: number;
  /** Карточка компонента в каталоге; `null` — такой позиции в Sheerly нет. */
  product: { id: string; kind: string; imageUrl: string | null } | null;
};

export type Composition =
  | { kind: "ready"; lines: CompositionLine[] }
  /** Quick Resto не подключён или позиция с ним не связана — раздел не показываем. */
  | { kind: "none" };

type LinkRow = {
  id: string;
  kind: string;
  external_id: string;
  class_name: string | null;
  primary_image_file_id: string | null;
};

/**
 * Состав блюда или полуфабриката по техкарте Quick Resto. Тот же разбор, что у актов
 * приготовления (`stock/acts/cooking.ts`), поэтому количества совпадают с расходом акта.
 * Доступ (`inventory.view_products`) проверяет страница. Сбой Quick Resto — исключение.
 */
export async function loadComposition(input: {
  accountId: string;
  venueId: string;
  productId: string;
}): Promise<Composition> {
  const admin = asLooseDb(createAdminClient());
  const [{ data: product, error }, connection] = await Promise.all([
    admin
      .from<{ kind: string; external_id: string | null; class_name: string | null }>("ingredients")
      .select("kind,external_id,class_name:raw_payload->>className")
      .eq("account_id", input.accountId)
      .eq("id", input.productId)
      .maybeSingle(),
    getConnection(input.accountId),
  ]);
  if (error) throw new Error(error.message);
  const className = product
    ? productClassOf({
        productPayload: product.class_name ? { className: product.class_name } : null,
        productKind: product.kind,
      })
    : null;
  const externalId = product?.external_id ? Number(product.external_id) : NaN;
  if (!connection || !className || !Number.isFinite(externalId)) return { kind: "none" };

  const deps = await createStockActDeps({ accountId: input.accountId, venueId: input.venueId, userDb: admin });
  const rows = parseRouteCardRows(await deps.portFor("cooking").routeCard(className, externalId));
  const components = cookingComponents(rows, 1);
  const classById = new Map(rows.map((r) => [r.componentId, r.componentClassName]));

  // Ссылка на карточку и фото — по коду и классу Quick Resto: код сам по себе у разных
  // видов номенклатуры может совпасть.
  const links = (
    await Promise.all(
      chunk(components.map((c) => String(c.componentId)), 200).map((ids) =>
        fetchAllRows(() =>
          admin
            .from<LinkRow[]>("ingredients")
            .select("id,kind,external_id,class_name:raw_payload->>className,primary_image_file_id")
            .eq("account_id", input.accountId)
            .in("external_id", ids),
        ),
      ),
    )
  ).flat();
  const linkOf = (componentId: number) =>
    links.find(
      (l) =>
        Number(l.external_id) === componentId &&
        productClassOf({
          productPayload: l.class_name ? { className: l.class_name } : null,
          productKind: l.kind,
        }) === classById.get(componentId),
    ) ?? null;

  const fileIds = links.flatMap((l) => (l.primary_image_file_id ? [l.primary_image_file_id] : []));
  const files = new Map<string, string>();
  for (const ids of chunk(fileIds, 200)) {
    // Без фото состав всё равно полезен: ошибку чтения файлов не поднимаем.
    const { data } = await admin
      .from<Array<{ id: string; storage_path: string }>>("account_files")
      .select("id,storage_path")
      .eq("account_id", input.accountId)
      .in("id", ids);
    for (const f of data ?? []) files.set(f.id, f.storage_path);
  }

  return {
    kind: "ready",
    lines: components.map((c) => {
      const link = linkOf(c.componentId);
      const path = link?.primary_image_file_id ? files.get(link.primary_image_file_id) : null;
      return {
        key: c.componentId,
        name: c.name,
        unitName: c.unitName,
        quantity: c.quantity,
        product: link
          ? {
              id: link.id,
              kind: link.kind,
              imageUrl: path ? mediaUrl("account-attachments", path, { access: "admin" }) : null,
            }
          : null,
      };
    }),
  };
}
