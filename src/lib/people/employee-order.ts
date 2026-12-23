/**
 * Единый порядок сотрудников в выпадающих списках и фильтрах:
 * сначала действующие, потом бывшие, внутри каждой группы — по алфавиту.
 *
 * Список, где такой порядок нужен, не сортирует людей сам, а берёт отсюда —
 * иначе в одном месте бывшие окажутся вперемешку с действующими, в другом
 * имена пойдут в порядке добавления.
 */

type Orderable = { name: string; active?: boolean };

/** Порядок по алфавиту: «ё» стоит рядом с «е», регистр и пробелы по краям не важны. */
export function compareEmployeeNames(a: string, b: string): number {
  return a.trim().localeCompare(b.trim(), "ru", { sensitivity: "base" });
}

/** Действующие раньше бывших, затем по алфавиту. Без признака `active` человек считается действующим. */
export function compareEmployees(a: Orderable, b: Orderable): number {
  const aliveA = a.active !== false;
  const aliveB = b.active !== false;
  if (aliveA !== aliveB) return aliveA ? -1 : 1;
  return compareEmployeeNames(a.name, b.name);
}

/** Копия списка в едином порядке; исходный массив не меняется. */
export function sortEmployees<T extends Orderable>(list: readonly T[]): T[] {
  return [...list].sort(compareEmployees);
}
