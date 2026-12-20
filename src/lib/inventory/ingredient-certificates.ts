import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";

export type IngredientCertificate = {
  id: string;
  counterpartyId: string;
  counterpartyName: string;
  kind: string;
  number: string | null;
  product: string | null;
  validFrom: string | null;
  validUntil: string | null;
  note: string | null;
};

type Row = {
  certificate: {
    id: string;
    counterparty_id: string;
    kind: string;
    number: string | null;
    product: string | null;
    valid_from: string | null;
    valid_until: string | null;
    note: string | null;
    counterparty: { name: string; deleted_at: string | null } | null;
  } | null;
};

/**
 * Сертификаты, декларации и лицензии на позицию номенклатуры. Читаем служебным
 * ключом со строгим account_id: право на номенклатуру проверено страницей, а
 * сканов здесь нет — только номер, срок и контрагент.
 */
export async function listIngredientCertificates(
  accountId: string,
  ingredientId: string,
): Promise<IngredientCertificate[]> {
  const admin = asLooseDb(createAdminClient());
  const { data } = await admin
    .from<Row[]>("counterparty_certificate_items")
    .select(
      "certificate:counterparty_certificates!counterparty_certificate_items_certificate_fkey(id, counterparty_id, kind, number, product, valid_from, valid_until, note, counterparty:counterparties!counterparty_certificates_counterparty_fkey(name, deleted_at))",
    )
    .eq("account_id", accountId)
    .eq("ingredient_id", ingredientId);
  return (data ?? [])
    .flatMap((row) => (row.certificate && !row.certificate.counterparty?.deleted_at ? [row.certificate] : []))
    .map((c) => ({
      id: c.id,
      counterpartyId: c.counterparty_id,
      counterpartyName: c.counterparty?.name ?? "—",
      kind: c.kind,
      number: c.number,
      product: c.product,
      validFrom: c.valid_from,
      validUntil: c.valid_until,
      note: c.note,
    }))
    .sort((a, b) => (a.validUntil ?? "9999-12-31").localeCompare(b.validUntil ?? "9999-12-31"));
}
