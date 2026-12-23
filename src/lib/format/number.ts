/**
 * Номер документа в тексте: «№ АС3310», «№ ПН-880» — знак номера и неразрывный пробел.
 * В столбце с заголовком «Номер» знак не повторяем: там только сам номер.
 */
export function docNumber(value: string | number | null | undefined): string {
  const text = String(value ?? "").replace(/^\s*№\s*/, "").trim();
  return text ? `№\u00a0${text}` : "без номера";
}

/** Поиск по номеру: его копируют вместе со знаком («№ АС3310»), а в базе номер без знака. */
export function withoutNumberSign(query: string): string {
  return query.replace(/^\s*№\s*/, "");
}
