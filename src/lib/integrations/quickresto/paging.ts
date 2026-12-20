/**
 * Постраничное чтение select-эндпоинтов Quick Resto.
 *
 * Останавливаемся только на пустой странице или по потолку страниц: сервер
 * может отдать за раз меньше, чем просили, и «короткая» страница не значит
 * конец (для поиска акта по метке это дало бы ложное «не найден» и дубль акта).
 * `onPage` вернул true — остановка досрочно (нашли нужное).
 */
export async function scanPages<T>(
  fetchPage: (start: number) => Promise<T[]>,
  options: { pageSize: number; maxPages: number; onPage?: (rows: T[]) => boolean },
): Promise<{ rows: T[]; stopped: "empty" | "early" | "cap" }> {
  const rows: T[] = [];
  for (let page = 0; page < options.maxPages; page += 1) {
    const pageRows = await fetchPage(page * options.pageSize);
    if (pageRows.length === 0) return { rows, stopped: "empty" };
    rows.push(...pageRows);
    if (options.onPage?.(pageRows)) return { rows, stopped: "early" };
  }
  return { rows, stopped: "cap" };
}
