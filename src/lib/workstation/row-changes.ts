/**
 * Какие строки блока главной станции появились или поменялись после обновления
 * (живой пульс, опрос, действие) — их мягко подсвечивает `row-flash` (docs/motion.md).
 * Строку узнаём по ключу (`id` резерва, смены, задачи, выплаты), «поменялась» — по
 * подписи: короткой строке из того, что видно глазу и меняется по делу (статус,
 * время, ответственный). Тикающее («опаздывают 12 → 13 мин») в подпись не кладём —
 * иначе строка мигала бы каждую минуту. Чистый модуль без React.
 */

export type RowSignatures = ReadonlyMap<string, string>;

/** Подписи строк по ключам. */
export function rowSignatures<T>(rows: readonly T[], key: (row: T) => string, signature: (row: T) => string): Map<string, string> {
  return new Map(rows.map((row) => [key(row), signature(row)]));
}

/**
 * Ключи новых и изменённых строк. `prev = null` — первый показ блока: ничего не
 * подсвечиваем (строки и так проявляются по очереди). Ушедшие строки не считаются.
 */
export function changedRowKeys(prev: RowSignatures | null, next: RowSignatures): Set<string> {
  const out = new Set<string>();
  if (prev === null) return out;
  for (const [key, sig] of next) if (prev.get(key) !== sig) out.add(key);
  return out;
}

/** Сколько держится подсветка строки (`.row-flash` в globals.css). */
export const ROW_FLASH_MS = 1500;
