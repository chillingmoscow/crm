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

type Candidate = { kind: string; unit: string | null; sellingType: string | null };

/**
 * Что можно списывать целиком: ингредиент и полуфабрикат — всегда, блюдо — только
 * продаваемое порцией (`sellingType = WHOLE`, единица «порция»). Прочее (модификаторы и т. п.) — нет.
 */
export function isActProduct(row: Candidate): boolean {
  if (row.kind === "ingredient" || row.kind === "semi_finished") return true;
  if (row.kind !== "dish") return false;
  return row.sellingType === "WHOLE" && /порци/i.test(row.unit ?? "");
}

/** Что можно готовить: только полуфабрикат и блюдо (порционное, как в списании). */
export function isCookingProduct(row: Candidate): boolean {
  return row.kind !== "ingredient" && isActProduct(row);
}
