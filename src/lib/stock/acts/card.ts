// Карточка акта для экранов «Мои акты» и очереди ответственного. Сборка — чистая функция
// над уже прочитанными строками; чтение и адреса картинок — в acts-actions.ts.

import { payerHint } from "./payer-hint.ts";
import type { PayerPool } from "./payer-hint.ts";

/** Автор, чей профиль удалён: акт остаётся, имени нет. */
export const DELETED_AUTHOR = "Удалённый сотрудник";

export type StockActCard = {
  id: string;
  kind: string;
  status: string;
  revision: number;
  /** id null — профиль автора удалён («Удалённый сотрудник»). */
  author: { id: string | null; name: string; avatarUrl: string | null };
  occurredAt: string;
  /** Когда акт внесли в Sheerly: дату акта можно выбрать другую. */
  createdAt: string;
  /** Списание оформили с телефона: фото и комментарий обязательны и при правке. */
  fromPhone: boolean;
  /** Проводится сам, без ответственного (переработка до первого проведения). */
  autoPost: boolean;
  /** Переработка: шаблон, склады и что получилось; `lines` у неё — то, что ушло. */
  processing: {
    templateId: string | null;
    name: string;
    fromStore: string | null;
    toStore: string | null;
    results: Array<{ id: string; name: string; unitName: string | null; quantity: number }>;
  } | null;
  /** Накладная: поставщик, номер и склад; номер «» — «Без номера». */
  supply: {
    supplierExternalId: string;
    supplierName: string;
    number: string;
    storeExternalId: number | null;
    storeTitle: string | null;
    /** Сама не отправится: нужна правка или повтор человеком. */
    hold: boolean;
  } | null;
  comment: string | null;
  lines: Array<{
    id: string;
    productId: string;
    name: string;
    unitName: string | null;
    /** Вид позиции каталога (блюдо, ингредиент…) — для значка вместо фото. */
    productKind: string | null;
    quantity: number;
    catalogPhotoUrl: string | null;
    /** Фото из каталога крупно (просмотр по нажатию); null — как `catalogPhotoUrl`. */
    catalogPhotoFullUrl: string | null;
    /** Остаток до списания. Сейчас нигде не хранится — всегда null (экран читает остаток сам). */
    storeBefore: number | null;
    /** Накладная: сумма с НДС в копейках и ставка в процентах. */
    amountCents: number | null;
    vatRate: number | null;
  }>;
  /** Причина списания — одна на акт; у старого акта с разными причинами — через запятую. */
  reason: string | null;
  /** Внешний id причины Quick Resto для правки; null — причины нет или их несколько. */
  reasonExternalId: number | null;
  /** Фото акта по порядку: id файла и адрес. */
  photos: Array<{ fileId: string; url: string }>;
  payerHint: { pool: PayerPool | null; key: string | null };
  payer: { pool: PayerPool; key: string | null } | null;
  qrNumbers: string[];
  lastError: string | null;
  /** Причина отклонения — автор видит «Отклонён: …». */
  rejectReason: string | null;
};

export type RawAct = {
  id: string;
  kind: string;
  status: string;
  revision: number;
  /** null — профиль автора удалён. */
  created_by: string | null;
  occurred_at: string;
  created_at: string;
  from_phone: boolean;
  auto_post_by?: string | null;
  template_id?: string | null;
  template_name?: string | null;
  comment: string | null;
  payer_pool: PayerPool | null;
  payer_key: string | null;
  last_error: string | null;
  reject_reason?: string | null;
  supplier_external_id?: string | null;
  supplier_name?: string | null;
  supplier_number?: string | null;
  send_hold?: boolean;
};
export type RawLine = {
  id: string;
  act_id: string;
  position: number;
  product_id: string;
  product_name: string;
  unit_name: string | null;
  quantity: number | string;
  reason_external_id: number | string | null;
  role?: string;
  store_external_id?: number | string | null;
  amount_cents?: number | string | null;
  vat_rate?: number | string | null;
};
export type RawPhoto = { act_id: string; line_id: string | null; file_id: string; position: number };
export type RawDoc = { act_id: string; qr_number: string | null; deleted: boolean };

export type CardSources = {
  acts: RawAct[];
  lines: RawLine[];
  photos: RawPhoto[];
  docs: RawDoc[];
  authors: Map<string, { name: string; avatarUrl: string | null }>;
  /** Внешний id причины → название. */
  reasons: Map<number, string>;
  /** Внешний id склада → название (для переработки и накладной). */
  stores?: Map<number, string>;
  /** `account_files.id` → адрес картинки. */
  fileUrls: Map<string, string>;
  /** `ingredients.id` → адрес фото из каталога. */
  catalogPhotos: Map<string, string>;
  /** `ingredients.id` → адрес фото из каталога крупно. */
  catalogPhotosFull?: Map<string, string>;
  /** `ingredients.id` → вид позиции. */
  productKinds?: Map<string, string>;
  /** Подсказка плательщика считается только если переданы правила (очередь ответственного). */
  hint: null | {
    rules: { teamReasons: string[]; masterReasons: string[] };
    mastersDepartmentId: string | null;
  };
};

const EMPTY_HINT = { pool: null, key: null } as const;

export function buildStockActCards(src: CardSources): StockActCard[] {
  const group = <T extends { act_id: string }>(rows: T[]) => {
    const map = new Map<string, T[]>();
    for (const row of rows) {
      const list = map.get(row.act_id);
      if (list) list.push(row);
      else map.set(row.act_id, [row]);
    }
    return map;
  };
  const linesByAct = group(src.lines);
  const photosByAct = group(src.photos);
  const docsByAct = group(src.docs);

  return src.acts.map((act) => {
    const all = [...(linesByAct.get(act.id) ?? [])].sort((a, b) => a.position - b.position);
    const results = act.kind === "processing" ? all.filter((l) => l.role === "in") : [];
    const lines = results.length > 0 ? all.filter((l) => l.role !== "in") : all;
    const storeOf = (line: RawLine | undefined) =>
      line?.store_external_id == null ? null : (src.stores?.get(Number(line.store_external_id)) ?? null);
    const photos = [...(photosByAct.get(act.id) ?? [])].sort((a, b) => a.position - b.position);
    const lineOrder = new Map(lines.map((l, i) => [l.id, i]));
    const orderedPhotos = [...photos].sort(
      (a, b) =>
        (lineOrder.get(a.line_id ?? "") ?? Number.MAX_SAFE_INTEGER) -
          (lineOrder.get(b.line_id ?? "") ?? Number.MAX_SAFE_INTEGER) || a.position - b.position,
    );
    const author = act.created_by === null ? undefined : src.authors.get(act.created_by);
    const reasonIds = [...new Set(lines.map((l) => (l.reason_external_id === null ? null : Number(l.reason_external_id))))];
    const reasons = reasonIds.map((id) => (id === null ? null : (src.reasons.get(id) ?? null)));

    let hint: { pool: PayerPool | null; key: string | null } = EMPTY_HINT;
    if (src.hint && act.kind === "writeoff" && lines.length > 0) {
      const { rules, mastersDepartmentId } = src.hint;
      const perReason = reasons.map((reasonTitle) => payerHint({ reasonTitle, rules, mastersDepartmentId }));
      const first = perReason[0];
      // Старый акт с причинами на разных плательщиков — подсказки нет: выбирает ответственный.
      hint = perReason.every((h) => h.pool === first.pool && h.key === first.key) ? first : EMPTY_HINT;
    }

    return {
      id: act.id,
      kind: act.kind,
      status: act.status,
      revision: act.revision,
      author: {
        id: act.created_by,
        name: act.created_by === null ? DELETED_AUTHOR : (author?.name ?? "Сотрудник"),
        avatarUrl: author?.avatarUrl ?? null,
      },
      occurredAt: act.occurred_at,
      createdAt: act.created_at,
      fromPhone: act.from_phone,
      autoPost: (act.auto_post_by ?? null) !== null,
      processing:
        act.kind === "processing"
          ? {
              templateId: act.template_id ?? null,
              name: act.template_name ?? "Переработка",
              fromStore: storeOf(lines[0]),
              toStore: storeOf(results[0]),
              results: results.map((l) => ({ id: l.id, name: l.product_name, unitName: l.unit_name, quantity: Number(l.quantity) })),
            }
          : null,
      supply:
        act.kind === "supply"
          ? {
              supplierExternalId: act.supplier_external_id ?? "",
              supplierName: act.supplier_name ?? "",
              number: act.supplier_number ?? "",
              storeExternalId: lines[0]?.store_external_id == null ? null : Number(lines[0].store_external_id),
              storeTitle: storeOf(lines[0]),
              hold: act.send_hold === true,
            }
          : null,
      comment: act.comment,
      lines: lines.map((line) => ({
        id: line.id,
        productId: line.product_id,
        name: line.product_name,
        unitName: line.unit_name,
        productKind: src.productKinds?.get(line.product_id) ?? null,
        quantity: Number(line.quantity),
        catalogPhotoUrl: src.catalogPhotos.get(line.product_id) ?? null,
        catalogPhotoFullUrl: src.catalogPhotosFull?.get(line.product_id) ?? null,
        storeBefore: null,
        amountCents: line.amount_cents == null ? null : Number(line.amount_cents),
        vatRate: line.vat_rate == null ? null : Number(line.vat_rate),
      })),
      reason: reasons.filter(Boolean).join(", ") || null,
      reasonExternalId: reasonIds.length === 1 ? reasonIds[0] : null,
      photos: orderedPhotos.flatMap((p) => {
        const url = src.fileUrls.get(p.file_id);
        return url ? [{ fileId: p.file_id, url }] : [];
      }),
      payerHint: hint,
      payer: act.payer_pool ? { pool: act.payer_pool, key: act.payer_key } : null,
      qrNumbers: (docsByAct.get(act.id) ?? [])
        .filter((d) => !d.deleted && d.qr_number)
        .map((d) => d.qr_number as string)
        .sort((x, y) => x.localeCompare(y, "ru", { numeric: true })),
      lastError: act.last_error,
      rejectReason: act.reject_reason ?? null,
    };
  });
}
