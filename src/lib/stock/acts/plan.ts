/** Чистая раскладка строк акта Sheerly по документам Quick Resto. */
export type ActLine = {
  id: string;
  productExternalId: number;
  productClass: string;
  measureUnitId: number;
  quantity: number;
  reasonExternalId: number | null;
  storeExternalId: number;
  /** Категория переработки: на категорию — свой документ. */
  groupKey?: string | null;
};

export type QrDocumentPlan = {
  storeExternalId: number;
  reasonExternalId: number | null;
  /** Только у переработки. */
  groupKey?: string;
  lineIds: string[];
};

/**
 * В Quick Resto склад и причина — на весь акт: одна группа на пару (склад, причина). У
 * переработки к складу добавляется категория: общий акт смешал бы их себестоимость.
 */
export function planQrDocuments(lines: ActLine[]): QrDocumentPlan[] {
  const groups = new Map<string, QrDocumentPlan>();
  for (const l of lines) {
    const key = `${l.storeExternalId}:${l.reasonExternalId ?? "null"}:${l.groupKey ?? ""}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        storeExternalId: l.storeExternalId,
        reasonExternalId: l.reasonExternalId,
        ...(l.groupKey ? { groupKey: l.groupKey } : {}),
        lineIds: [],
      };
      groups.set(key, g);
    }
    g.lineIds.push(l.id);
  }
  return [...groups.values()];
}
