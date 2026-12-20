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
  comment: string | null;
  lines: Array<{
    id: string;
    productId: string;
    name: string;
    unitName: string | null;
    quantity: number;
    reason: string | null;
    /** Внешний id причины Quick Resto (для правки акта). */
    reasonExternalId: number | null;
    myFault: boolean;
    /** Фото позиции по порядку: id файла и адрес (для правки акта). */
    lineFiles: Array<{ fileId: string; url: string }>;
    /** Первое фото позиции (все фото акта — в `photos`). */
    photoUrl: string | null;
    catalogPhotoUrl: string | null;
    /** Фото из каталога крупно (просмотр по нажатию); null — как `catalogPhotoUrl`. */
    catalogPhotoFullUrl: string | null;
    /** Остаток до списания. Сейчас нигде не хранится — всегда null (экран читает остаток сам). */
    storeBefore: number | null;
  }>;
  /** Все фото акта по порядку позиций. */
  photos: string[];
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
  comment: string | null;
  payer_pool: PayerPool | null;
  payer_key: string | null;
  last_error: string | null;
  reject_reason?: string | null;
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
  my_fault: boolean;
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
  /** `account_files.id` → адрес картинки. */
  fileUrls: Map<string, string>;
  /** `ingredients.id` → адрес фото из каталога. */
  catalogPhotos: Map<string, string>;
  /** `ingredients.id` → адрес фото из каталога крупно. */
  catalogPhotosFull?: Map<string, string>;
  /** Подсказка плательщика считается только если переданы правила (очередь ответственного). */
  hint: null | {
    rules: { teamReasons: string[]; masterReasons: string[] };
    mastersDepartmentId: string | null;
    /** Автор акта → его сотрудник в зарплате (`payroll_employees.id`). */
    employeeByAuthor: Map<string, string>;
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
    const lines = [...(linesByAct.get(act.id) ?? [])].sort((a, b) => a.position - b.position);
    const photos = [...(photosByAct.get(act.id) ?? [])].sort((a, b) => a.position - b.position);
    const photoOf = (p: RawPhoto) => src.fileUrls.get(p.file_id) ?? null;
    const lineOrder = new Map(lines.map((l, i) => [l.id, i]));
    const orderedPhotos = [...photos].sort(
      (a, b) =>
        (lineOrder.get(a.line_id ?? "") ?? Number.MAX_SAFE_INTEGER) -
          (lineOrder.get(b.line_id ?? "") ?? Number.MAX_SAFE_INTEGER) || a.position - b.position,
    );
    const author = act.created_by === null ? undefined : src.authors.get(act.created_by);
    const reasonTitle = (line: RawLine) =>
      line.reason_external_id === null ? null : (src.reasons.get(Number(line.reason_external_id)) ?? null);

    let hint: { pool: PayerPool | null; key: string | null } = EMPTY_HINT;
    if (src.hint && act.kind === "writeoff" && lines.length > 0) {
      const perLine = lines.map((line) =>
        payerHint({
          myFault: line.my_fault,
          authorEmployeeId: act.created_by === null ? null : (src.hint!.employeeByAuthor.get(act.created_by) ?? null),
          reasonTitle: reasonTitle(line),
          rules: src.hint!.rules,
          mastersDepartmentId: src.hint!.mastersDepartmentId,
        }),
      );
      const first = perLine[0];
      // Позиции с разными плательщиками — подсказки нет: выбирает ответственный.
      hint = perLine.every((h) => h.pool === first.pool && h.key === first.key) ? first : EMPTY_HINT;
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
      comment: act.comment,
      lines: lines.map((line) => {
        const ownPhotos = photos.filter((p) => p.line_id === line.id).sort((a, b) => a.position - b.position);
        const own = ownPhotos[0];
        return {
          id: line.id,
          productId: line.product_id,
          name: line.product_name,
          unitName: line.unit_name,
          quantity: Number(line.quantity),
          reason: reasonTitle(line),
          reasonExternalId: line.reason_external_id === null ? null : Number(line.reason_external_id),
          myFault: line.my_fault,
          lineFiles: ownPhotos.flatMap((p) => {
            const url = photoOf(p);
            return url ? [{ fileId: p.file_id, url }] : [];
          }),
          photoUrl: own ? photoOf(own) : null,
          catalogPhotoUrl: src.catalogPhotos.get(line.product_id) ?? null,
          catalogPhotoFullUrl: src.catalogPhotosFull?.get(line.product_id) ?? null,
          storeBefore: null,
        };
      }),
      photos: orderedPhotos.map(photoOf).filter((url): url is string => url !== null),
      payerHint: hint,
      payer: act.payer_pool ? { pool: act.payer_pool, key: act.payer_key } : null,
      qrNumbers: (docsByAct.get(act.id) ?? [])
        .filter((d) => !d.deleted && d.qr_number)
        .map((d) => d.qr_number as string),
      lastError: act.last_error,
      rejectReason: act.reject_reason ?? null,
    };
  });
}
