/** Чистая раскладка строк акта Sheerly по документам Quick Resto. */
export type ActLine = {
  id: string;
  productExternalId: number;
  productClass: string;
  measureUnitId: number;
  quantity: number;
  reasonExternalId: number | null;
  storeExternalId: number;
};

export type QrDocumentPlan = {
  storeExternalId: number;
  reasonExternalId: number | null;
  lineIds: string[];
};

/** В Quick Resto склад и причина — на весь акт: одна группа на пару (склад, причина). */
export function planQrDocuments(lines: ActLine[]): QrDocumentPlan[] {
  const groups = new Map<string, QrDocumentPlan>();
  for (const l of lines) {
    const key = `${l.storeExternalId}:${l.reasonExternalId ?? "null"}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        storeExternalId: l.storeExternalId,
        reasonExternalId: l.reasonExternalId,
        lineIds: [],
      };
      groups.set(key, g);
    }
    g.lineIds.push(l.id);
  }
  return [...groups.values()];
}
