// Поиск позиции в форме акта: без регистра (это делает ilike), с «ё» = «е», по словам
// в любом порядке, в названии или артикуле.

/** Сколько слов запроса учитывается (остальные отбрасываются). */
const MAX_WORDS = 5;

/** Шаблон одного слова для `ilike`: служебные символы экранированы, «е» и «ё» — любой одиночный символ. */
export function productSearchPattern(word: string): string | null {
  const text = word.normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!text) return null;
  const escaped = text.replace(/[\\%_]/g, (c) => `\\${c}`).replace(/[еЕёЁ]/g, "_");
  return `%${escaped}%`;
}

/** Слова запроса: «мята табак» находит «Табак Мята». */
export function productSearchWords(query: string): string[] {
  return query
    .normalize("NFKC")
    .slice(0, 200)
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, MAX_WORDS);
}

/** Значение фильтра PostgREST в кавычках: запятые, скобки и точки внутри не ломают разбор. */
function quoted(value: string): string {
  return `"${value.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
}

/**
 * Фильтр для `.or(...)`: каждое слово — в названии или артикуле, все слова обязательны.
 * `and(or(name.ilike."%мята%",article.ilike."%мята%"),or(…))`; null — искать нечего.
 */
export function productSearchFilter(query: string): string | null {
  const parts = productSearchWords(query)
    .map(productSearchPattern)
    .filter((p): p is string => p !== null)
    .map((p) => `or(name.ilike.${quoted(p)},article.ilike.${quoted(p)})`);
  return parts.length ? `and(${parts.join(",")})` : null;
}

/** Фильтр для `.or(...)`: названия, которые начинаются с одной из категорий шаблона переработки. */
export function categoryFilter(categories: readonly string[]): string {
  return categories.map((c) => `name.ilike.${quoted(`${c.replace(/[\\%_]/g, (x) => `\\${x}`)}%`)}`).join(",");
}

/** Что это за позиция: в каталоге «Coca-Cola» есть и ингредиентом, и блюдом, — без подписи их не различить. */
export const PRODUCT_KIND_LABEL: Record<string, string> = {
  ingredient: "Ингредиент",
  semi_finished: "Полуфабрикат",
  dish: "Блюдо",
  modifier: "Модификатор",
};

/** Списать можно любую позицию: строка списания Quick Resto принимает все четыре вида. */
export const WRITEOFF_PRODUCT_KINDS: readonly string[] = ["ingredient", "semi_finished", "dish", "modifier"];
/** Приготовить — то, у чего бывает техкарта; пустую техкарту отклонит проверка состава. */
export const COOKING_PRODUCT_KINDS: readonly string[] = ["semi_finished", "dish"];
/** Накладная Quick Resto принимает только ингредиенты. */
export const SUPPLY_PRODUCT_KINDS: readonly string[] = ["ingredient"];

/** Сколько позиций показывает поиск; дальше — просьба уточнить название. */
export const PRODUCT_SEARCH_LIMIT = 50;

const plain = (text: string) => text.normalize("NFKC").toLocaleLowerCase("ru-RU").replaceAll("ё", "е").trim();

/**
 * Порядок выдачи: сначала названия, которые начинаются с запроса, дальше по алфавиту.
 * Модификаторы — в конце: они повторяют названия ингредиентов и блюд, а списывают их редко.
 */
export function rankProducts<T extends { name: string; kind: string }>(rows: readonly T[], query: string): T[] {
  const needle = plain(query);
  const rank = (r: T) => (r.kind === "modifier" ? 2 : 0) + (plain(r.name).startsWith(needle) ? 0 : 1);
  return [...rows].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "ru"));
}

/**
 * Поиск по уже загруженным позициям (переработка: табаки шаблона с остатком склада): те же
 * слова в любом порядке, «ё» = «е». Сначала то, что есть на складе, дальше по алфавиту.
 */
export function filterProducts<T extends { name: string; stock: number | null }>(rows: readonly T[], query: string): T[] {
  const words = productSearchWords(query).map(plain);
  if (words.length === 0) return [];
  const empty = (r: T) => (r.stock !== null && r.stock <= 0 ? 1 : 0);
  return rows
    .filter((r) => words.every((w) => plain(r.name).includes(w)))
    .sort((a, b) => empty(a) - empty(b) || a.name.localeCompare(b.name, "ru"));
}
