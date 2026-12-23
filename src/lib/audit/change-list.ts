/**
 * Что показывать под событием журнала из `details.changes`
 * (`[{ field, old, new }]`, пишут триггеры и server actions).
 *
 * Чистые функции без алиасов — их гоняет `node:test`.
 */

export interface FieldChange {
  field: string;
  old: unknown;
  new: unknown;
}

/** Изменённые поля события. Прячем только действительно равные значения:
 *  журнал не должен терять правки. */
export function changeList(details: Record<string, unknown>): FieldChange[] {
  const raw = details.changes;
  if (!Array.isArray(raw)) return [];
  const changes: FieldChange[] = [];
  for (const c of raw) {
    const obj = (c ?? {}) as Record<string, unknown>;
    if (typeof obj.field !== "string" || !obj.field) continue;
    if (JSON.stringify(obj.old ?? null) === JSON.stringify(obj.new ?? null)) continue;
    changes.push({ field: obj.field, old: obj.old, new: obj.new });
  }
  return changes;
}

/**
 * Текст «было» и «стало». `same` — значения разные, а выглядят одинаково
 * (время в пределах дня, конец длинного текста, другая запись без названия):
 * «5 сен → 5 сен» сбивало с толку, поэтому строка пишет «5 сен, изменено».
 */
export function changeTexts(
  change: FieldChange,
  format: (field: string, value: unknown) => string,
): { before: string; after: string; same: boolean } {
  const before = format(change.field, change.old);
  const after = format(change.field, change.new);
  return { before, after, same: before === after };
}
