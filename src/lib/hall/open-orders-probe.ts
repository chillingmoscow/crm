/**
 * Временная проба (миграция 506): что Quick Resto отдаёт об открытом заказе и что из этого
 * переживает перенос на другой стол. Убрать вместе с таблицей после разбора пробного переноса.
 * Берём только простые поля заказа; тексты о гостях, имена и вложенные объекты не берём.
 */
export type ProbeRow = {
  fields: Record<string, number | boolean | string>;
  tableId: number | null;
  tableTitle: string | null;
  waiterId: number | null;
  /** Имена вложенных объектов ответа — без их содержимого. */
  objects: string[];
};

const PRIVATE_KEY = /name|phone|mail|address|comment|customer|note|card/i;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const num = (v: unknown): number | null => (typeof v === "number" ? v : null);

export function probeRows(raw: unknown): ProbeRow[] {
  if (!Array.isArray(raw)) return [];
  const out: ProbeRow[] = [];
  for (const item of raw) {
    const r = obj(item);
    if (!r) continue;
    const fields: ProbeRow["fields"] = {};
    const objects: string[] = [];
    for (const [key, v] of Object.entries(r)) {
      if (v !== null && typeof v === "object") objects.push(key);
      else if (PRIVATE_KEY.test(key)) continue;
      else if (typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && v.length <= 64)) fields[key] = v;
    }
    const table = obj(r.table);
    out.push({
      fields,
      tableId: num(table?.id),
      tableTitle: typeof table?.title === "string" ? table.title.slice(0, 64) : null,
      waiterId: num(obj(r.currentWaiter)?.id),
      objects: objects.sort(),
    });
  }
  return out;
}
