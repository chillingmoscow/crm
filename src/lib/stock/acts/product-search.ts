// Поиск позиции в форме акта: без регистра (это делает ilike) и с «ё» = «е».

/** Шаблон для `ilike`: служебные символы экранированы, «е» и «ё» — любой одиночный символ. */
export function productSearchPattern(query: string): string | null {
  const text = query.normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!text) return null;
  const escaped = text.replace(/[\\%_]/g, (c) => `\\${c}`).replace(/[еЕёЁ]/g, "_");
  return `%${escaped}%`;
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
