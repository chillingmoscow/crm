/**
 * Что мешает удалить навсегда заведение или должность (миграция 435).
 *
 * RPC `venue_delete_blockers` / `role_delete_blockers` отдают таблицы
 * с историей, которые ссылаются на запись, и число строк. Здесь таблицы
 * сводятся в разделы, понятные пользователю: «Зарплата», «Продажи»…
 * Таблицу, которой нет в списке, показываем как «Другие данные»: проверка
 * берёт таблицы из схемы базы, и новая таблица с историей попадёт в окно
 * сразу, а не останется незамеченной.
 */

export type DeleteBlockerRow = { table_name: string; row_count: number | string };

export type DeleteBlockerSection = { label: string; count: number; hint?: string };

const OTHER = "Другие данные";

/** Порядок — порядок строк в окне удаления; первое совпадение решает. */
const SECTIONS: Array<{ label: string; hint?: string; match: (table: string) => boolean }> = [
  {
    label: "Настройки зарплаты",
    hint: "Статья ФОТ должности выбрана в настройках зарплаты — выберите там другую",
    match: (t) => t === "payroll_settings",
  },
  { label: "Зарплата", match: (t) => t.startsWith("payroll_") },
  { label: "Продажи", match: (t) => t.startsWith("sales_") },
  {
    label: "Касса и сверки",
    match: (t) =>
      t.startsWith("cash_") || t.startsWith("finance_settlement_") || t.startsWith("finance_execution_"),
  },
  { label: "Резервы", match: (t) => t === "reservations" },
  { label: "Гости", match: (t) => t.startsWith("crm_guest") },
  { label: "Задачи графика", match: (t) => t.startsWith("schedule_task_") },
  { label: "Чек-листы", match: (t) => t === "schedule_runs" },
  { label: "График", match: (t) => t.startsWith("schedule_") },
  {
    label: "Склад и списания",
    match: (t) => t.startsWith("stock_") || t.startsWith("inventory_") || t.startsWith("writeoff_"),
  },
  { label: "Поставки", match: (t) => t.startsWith("supply_") },
  { label: "Кандидаты", match: (t) => t.startsWith("candidate") },
  { label: "Увольнения и восстановления", match: (t) => t.startsWith("staff_") },
];

function sectionOf(table: string) {
  const bare = table.replace(/^[a-z_]+\./, "");
  return SECTIONS.find((s) => s.match(bare));
}

/** Строки RPC → разделы с суммой записей, в порядке `SECTIONS`. */
export function deleteBlockerSections(rows: DeleteBlockerRow[]): DeleteBlockerSection[] {
  const totals = new Map<string, number>();
  for (const row of rows) {
    const count = Number(row.row_count);
    if (!Number.isFinite(count) || count <= 0) continue;
    const label = sectionOf(row.table_name)?.label ?? OTHER;
    totals.set(label, (totals.get(label) ?? 0) + count);
  }
  const order: Array<{ label: string; hint?: string }> = [...SECTIONS, { label: OTHER }];
  return order
    .filter((s) => totals.has(s.label))
    .map((s) => ({ label: s.label, count: totals.get(s.label)!, ...(s.hint ? { hint: s.hint } : {}) }));
}

/** «зарплата, продажи и график» — для текста отказа. */
export function deleteBlockerPhrase(sections: DeleteBlockerSection[]): string {
  const names = sections.map((s) => s.label.toLocaleLowerCase("ru"));
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} и ${names[names.length - 1]}`;
}

type DbError = { code?: string | null; message?: string | null };

/**
 * Отказ базы в удалении заведения из-за истории: ключ без каскада (23503)
 * или проверка истории в триггерах (миграции 432 и 435, текст начинается
 * с «Удалить заведение навсегда нельзя»). Заведение уже в архиве, поэтому
 * текст говорит, что оно там и останется. Другой ошибке — null: её текст
 * разбирает `errorText`.
 */
export function venueDeleteRefusal(error: DbError, sections: DeleteBlockerSection[]): string | null {
  const history =
    error.code === "23503" || (error.message ?? "").startsWith("Удалить заведение навсегда нельзя");
  if (!history) return null;
  const phrase = deleteBlockerPhrase(sections);
  return phrase
    ? `Заведение нельзя удалить навсегда: с ним связаны ${phrase}. Оно останется в архиве`
    : "Заведение нельзя удалить навсегда: с ним связаны данные, которые нельзя стереть. Оно останется в архиве";
}

/** Отказ ключа без каскада (23503) в удалении должности; другой ошибке — null. */
export function roleDeleteRefusal(error: DbError, sections: DeleteBlockerSection[]): string | null {
  if (error.code !== "23503") return null;
  const phrase = deleteBlockerPhrase(sections);
  return phrase
    ? `Должность нельзя удалить: с ней связаны ${phrase}`
    : "Должность нельзя удалить: с ней связаны данные, которые нельзя стереть";
}
