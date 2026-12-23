/**
 * Поля-ссылки в `details.changes` («группа: <id> → <id>»): триггер пишет id,
 * а в журнале нужно название. Список событий собирает id, одним запросом
 * берёт названия и подменяет значения до рендера. Удалённый объект
 * показывается подписью `missing`, а не голым id. Правки операций с миграции
 * 372 хранят сразу название, поэтому заменяем только то, что похоже на id.
 *
 * Чистые функции без алиасов — их гоняет `node:test`.
 */

type Change = { field?: unknown; old?: unknown; new?: unknown };

function changesOf(details: Record<string, unknown> | null | undefined): Change[] {
  const raw = details?.changes;
  return Array.isArray(raw) ? (raw as Change[]) : [];
}

/** Все id из изменений поля `field`. */
export function collectChangeIds(
  details: Record<string, unknown> | null | undefined,
  field: string,
): string[] {
  const ids: string[] = [];
  for (const c of changesOf(details)) {
    if (c.field !== field) continue;
    for (const v of [c.old, c.new]) if (typeof v === "string" && v) ids.push(v);
  }
  return ids;
}

/** Копия `details`, где id поля `field` заменены названиями. Без `names`
 *  (названия не прочитались) `details` остаётся как есть: удалённым не называем. */
export function resolveChangeIds(
  details: Record<string, unknown>,
  field: string,
  names: Map<string, string> | null | undefined,
  missing: string,
): Record<string, unknown> {
  const changes = changesOf(details);
  if (!names || !changes.some((c) => c.field === field)) return details;
  const label = (v: unknown) => (typeof v === "string" && v ? (names.get(v) ?? missing) : v);
  return {
    ...details,
    changes: changes.map((c) => (c.field === field ? { ...c, old: label(c.old), new: label(c.new) } : c)),
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isRecordId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export type ChangeRefTable =
  | "legal_entities"
  | "bank_accounts"
  | "finance_categories"
  | "counterparties"
  | "venues";

/** Поля, у которых смысл id не зависит от вида записи, и подпись удалённого объекта. */
export const CHANGE_REFS: Record<string, { table: ChangeRefTable; missing: string }> = {
  default_legal_entity_id: { table: "legal_entities", missing: "Удалённое юрлицо" },
  to_legal_entity_id: { table: "legal_entities", missing: "Удалённое юрлицо" },
  bank_account_id: { table: "bank_accounts", missing: "Удалённый счёт" },
  to_bank_account_id: { table: "bank_accounts", missing: "Удалённый счёт" },
  category_id: { table: "finance_categories", missing: "Удалённая статья" },
  counterparty_id: { table: "counterparties", missing: "Удалённый контрагент" },
  venue_id: { table: "venues", missing: "Удалённое заведение" },
};

/** Какие названия нужны событиям страницы: таблица → id. */
export function collectChangeRefs(
  events: Array<Record<string, unknown> | null | undefined>,
): Map<ChangeRefTable, string[]> {
  const byTable = new Map<ChangeRefTable, Set<string>>();
  for (const details of events) {
    for (const [field, ref] of Object.entries(CHANGE_REFS)) {
      for (const id of collectChangeIds(details, field)) {
        if (!isRecordId(id)) continue;
        const ids = byTable.get(ref.table) ?? new Set<string>();
        ids.add(id);
        byTable.set(ref.table, ids);
      }
    }
  }
  return new Map([...byTable].map(([table, ids]) => [table, [...ids]]));
}

/**
 * Копия `details` с названиями вместо id во всех полях `CHANGE_REFS`. Таблицы, которой
 * нет в `names` (не прочиталась), не трогаем: «удалённое» про неё сказать нельзя.
 */
export function resolveChangeRefs(
  details: Record<string, unknown>,
  names: Map<ChangeRefTable, Map<string, string>>,
): Record<string, unknown> {
  const changes = changesOf(details);
  if (!changes.some((c) => typeof c.field === "string" && c.field in CHANGE_REFS)) return details;
  return {
    ...details,
    changes: changes.map((c) => {
      const ref = typeof c.field === "string" ? CHANGE_REFS[c.field] : undefined;
      if (!ref) return c;
      const known = names.get(ref.table);
      const label = (v: unknown) =>
        isRecordId(v) && known ? (known.get(v) ?? ref.missing) : v;
      return { ...c, old: label(c.old), new: label(c.new) };
    }),
  };
}
