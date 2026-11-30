/** Стол из схемы столов Quick Resto — для выбора «Стол в Quick Resto» у стола заведения. */
export type QuickRestoTableOption = { id: number; title: string; hall: string };

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/**
 * Столы схемы (`front.tablemanagement` → `TableScheme`): залы в `webHalls[]`, у стола
 * числовой `id` (стабилен — на него ссылается чек), `title` — номер. Удалённые
 * (`deleted: true`) не предлагаем: схема хранит их навсегда.
 */
export function quickRestoTablesOf(scheme: unknown): QuickRestoTableOption[] {
  const halls = rec(scheme).webHalls;
  const out: QuickRestoTableOption[] = [];
  for (const h of Array.isArray(halls) ? halls : []) {
    const hall = rec(h);
    if (hall.deleted === true) continue;
    const hallTitle = String(hall.title ?? hall.name ?? "").trim() || "Зал";
    for (const t of Array.isArray(hall.tables) ? hall.tables : []) {
      const table = rec(t);
      if (table.deleted === true || !Number.isSafeInteger(table.id) || (table.id as number) <= 0) continue;
      const title = String(table.title ?? table.itemTitle ?? "").trim();
      out.push({ id: table.id as number, title: title || `id ${table.id}`, hall: hallTitle });
    }
  }
  return out;
}
