/**
 * Что мешает удалить навсегда заведение или должность (миграция 427).
 *
 * RPC `venue_delete_blockers` / `role_delete_blockers` отдают таблицы
 * с историей, которые ссылаются на запись, и число строк. Здесь таблицы
 * сводятся в разделы, понятные пользователю: «Зарплата», «Продажи»…
 * Таблицу, которой нет в списке, показываем как «Другие данные»: проверка
 * берёт таблицы из схемы базы, и новая таблица с историей попадёт в окно
 * сразу, а не останется незамеченной.
 */

export type DeleteBlockerRow = { table_name: string; row_count: number | string };

export type DeleteBlockerSection = { label: string; count: number };

const OTHER = "Другие данные";

/** Порядок — порядок строк в окне удаления. */
const SECTIONS: Array<{ label: string; match: (table: string) => boolean }> = [
  { label: "Зарплата", match: (t) => t.startsWith("payroll_") },
  { label: "Продажи", match: (t) => t.startsWith("sales_") },
  { label: "Задачи графика", match: (t) => t.startsWith("schedule_task_") },
  { label: "График", match: (t) => t.startsWith("schedule_") },
  {
    label: "Склад и списания",
    match: (t) => t.startsWith("stock_") || t.startsWith("inventory_") || t.startsWith("writeoff_"),
  },
  { label: "Поставки", match: (t) => t.startsWith("supply_") },
  { label: "Кандидаты", match: (t) => t.startsWith("candidate") },
  { label: "Увольнения и восстановления", match: (t) => t.startsWith("staff_") },
];

function sectionOf(table: string): string {
  const bare = table.replace(/^[a-z_]+\./, "");
  return SECTIONS.find((s) => s.match(bare))?.label ?? OTHER;
}

/** Строки RPC → разделы с суммой записей, в порядке `SECTIONS`. */
export function deleteBlockerSections(rows: DeleteBlockerRow[]): DeleteBlockerSection[] {
  const totals = new Map<string, number>();
  for (const row of rows) {
    const count = Number(row.row_count);
    if (!Number.isFinite(count) || count <= 0) continue;
    const label = sectionOf(row.table_name);
    totals.set(label, (totals.get(label) ?? 0) + count);
  }
  const order = [...SECTIONS.map((s) => s.label), OTHER];
  return order
    .filter((label) => totals.has(label))
    .map((label) => ({ label, count: totals.get(label)! }));
}

/** «зарплата, продажи и график» — для текста отказа. */
export function deleteBlockerPhrase(sections: DeleteBlockerSection[]): string {
  const names = sections.map((s) => s.label.toLocaleLowerCase("ru"));
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} и ${names[names.length - 1]}`;
}
