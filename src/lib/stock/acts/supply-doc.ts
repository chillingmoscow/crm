/**
 * Приходная накладная в Quick Resto: тело шапки и строки, сверка записанного с тем, что отправляли.
 * Контракт — docs/quickresto-integration.md, «Операции над приходной накладной».
 */
import { discardComment, STORE_CLASS } from "./qr-body.ts";
import { supplyTotals, vatCents } from "./supply-money.ts";

export const SUPPLY_CLASS = "ru.edgex.quickresto.modules.warehouse.documents.incoming.IncomingInvoice";
export const SUPPLY_ITEM_CLASS = "ru.edgex.quickresto.modules.warehouse.documents.items.common.InvoiceItem";
export const VAT_CLASS = "ru.edgex.quickresto.modules.core.dictionaries.vat.Vat";

export const SUPPLY_SUM_ERROR = "Сумма в Quick Resto не сошлась";
export const SUPPLY_HEADER_ERROR = "Quick Resto записал другого поставщика, номер или склад";
/** Черновик с отметкой оплаты не удаляем и не пересоздаём: вместе с ним пропали бы дата и счёт оплаты. */
export const SUPPLY_PAID_ERROR = "Накладная отмечена оплаченной в Quick Resto — сначала снимите там отметку оплаты";

export type SupplyMoneyLine = {
  productExternalId: number | null;
  quantity: number;
  amountCents: number;
  vatRate: number;
};

export function supplyHeaderBody(input: {
  number: string;
  invoiceDate: number;
  supplier: { externalId: number; className: string };
  storeExternalId: number;
  storeTitle: string;
  actId: string;
  comment: string | null;
}): object {
  return {
    className: SUPPLY_CLASS,
    documentNumber: input.number,
    title: input.number,
    invoiceDate: input.invoiceDate,
    provider: { id: input.supplier.externalId, className: input.supplier.className },
    store: { id: input.storeExternalId, title: input.storeTitle, className: STORE_CLASS },
    comment: discardComment(input.actId, input.comment),
    extraExpenses: 0,
    paid: false,
    processed: false,
    deleted: false,
    external: false,
    transactionRegTime: input.invoiceDate,
    totalSum: 0,
    hasInvoiceItems: false,
    permanent: false,
  };
}

/**
 * Суммы строки. Quick Resto хранит присланную сумму, но цену без НДС сам не выводит: без неё вся
 * сумма уходит в налог, поэтому считаем и присылаем всё.
 */
export function supplySums(amountCents: number, vatRate: number, quantity: number) {
  const vat = vatCents(amountCents, vatRate);
  return {
    fixedTotalSum: amountCents / 100,
    fixedVatSum: vat / 100,
    fixedTotalSumWithoutVat: (amountCents - vat) / 100,
    priceWithVat: amountCents / 100 / quantity,
    price: (amountCents - vat) / 100 / quantity,
  };
}

export function supplyItemBody(
  product: unknown,
  line: { quantity: number; amountCents: number; vatRate: number },
  vatExternalId: number,
): object {
  const p = product !== null && typeof product === "object" ? (product as Record<string, unknown>) : {};
  return {
    className: SUPPLY_ITEM_CLASS,
    product,
    measureUnit: p.measureUnit ?? null,
    actualAmount: line.quantity,
    effectiveAmount: 0,
    vat: { id: vatExternalId, className: VAT_CLASS, value: line.vatRate, taxType: "priceIncludesVat" },
    ...supplySums(line.amountCents, line.vatRate, line.quantity),
  };
}

const cents = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? Math.round(value * 100) : null;

const refId = (value: unknown): number | null => {
  const id = value !== null && typeof value === "object" ? (value as { id?: unknown }).id : null;
  return typeof id === "number" ? id : null;
};

type SupplyDocLike = Record<string, unknown> & { invoiceItems: Array<Record<string, unknown>> };

export function supplyLineMatches(item: Record<string, unknown>, line: SupplyMoneyLine): boolean {
  const amount = cents(item.fixedTotalSum);
  const vat = cents(item.fixedVatSum) ?? 0;
  return (
    refId(item.product) === line.productExternalId &&
    typeof item.actualAmount === "number" &&
    Math.abs(item.actualAmount - line.quantity) < 0.0005 &&
    amount !== null &&
    Math.abs(amount - line.amountCents) <= 1 &&
    Math.abs(vat - vatCents(line.amountCents, line.vatRate)) <= 1
  );
}

/**
 * Деньги документа те же, что у накладной: сумма и НДС каждой строки и итог, допуск — копейка на
 * строку. Сверяем `fixedTotalSum`: `costPriceSum` считается от себестоимости, а не от цены накладной.
 */
export function supplySumsMatch(doc: SupplyDocLike, lines: SupplyMoneyLine[]): boolean {
  if (doc.invoiceItems.length !== lines.length) return false;
  const rest = [...doc.invoiceItems];
  for (const line of lines) {
    const at = rest.findIndex((item) => supplyLineMatches(item, line));
    if (at < 0) return false;
    rest.splice(at, 1);
  }
  const total = supplyTotals(lines);
  const docTotal = cents(doc.totalSum);
  const docVat = cents(doc.totalNds);
  return (
    docTotal !== null &&
    Math.abs(docTotal - total.amountCents) <= lines.length &&
    (docVat === null || Math.abs(docVat - total.vatCents) <= lines.length)
  );
}

/** Поставщик, номер и склад документа те же. «Без номера» — документ с номером самого Quick Resto («ПН…»). */
export function supplyHeaderMatches(
  doc: Record<string, unknown>,
  expected: { supplierExternalId: string; number: string; storeExternalId: number },
): boolean {
  const number = String(doc.documentNumber ?? "").trim();
  return (
    String(refId(doc.provider) ?? "") === expected.supplierExternalId &&
    refId(doc.store) === expected.storeExternalId &&
    (expected.number === "" ? /^ПН\s*\d+$/i.test(number) : number === expected.number)
  );
}
