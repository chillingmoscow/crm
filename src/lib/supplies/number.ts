import { docNumber } from "../format/number.ts";

/**
 * Номер накладной для показа: «№ ПН-880». Когда Quick Resto номера не дал, в данных
 * стоит заглушка «Накладная №123» — в тексте остаётся только «№ 123».
 */
export function supplyNumber(value: string | null | undefined): string {
  return docNumber((value ?? "").replace(/^\s*накладная(?=\s*№)|^без номера$/i, ""));
}
