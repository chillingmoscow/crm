/** Тела запросов Quick Resto для акта списания (проверены на проде, Task 0). */
export const DISCARD_CLASS =
  "ru.edgex.quickresto.modules.warehouse.documents.discard.DiscardInvoice";
export const DISCARD_ITEM_CLASS =
  "ru.edgex.quickresto.modules.warehouse.documents.items.common.InvoiceItem";
export const COOKING_CLASS =
  "ru.edgex.quickresto.modules.warehouse.documents.cooking.CookingInvoice";
export const COOKING_ITEM_CLASS =
  "ru.edgex.quickresto.modules.warehouse.documents.items.cooking.CookingItem";
export const STORE_CLASS =
  "ru.edgex.quickresto.modules.warehouse.store.Store";

const MARKER = "Sheerly:";

export function actMarker(actId: string): string {
  return MARKER + actId;
}

/** Комментарий акта Quick Resto: метка и комментарий сотрудника. */
export function discardComment(actId: string, comment: string | null): string {
  const note = comment?.trim();
  return note ? `${actMarker(actId)} ${note}` : actMarker(actId);
}

export function findMarker(comment: string | null): string | null {
  if (!comment) return null;
  const m = /Sheerly:([^\s]+)/.exec(comment);
  return m ? m[1] : null;
}

export function discardInvoiceBody(input: {
  number: string | null;
  invoiceDate: number;
  reason: { id: number; description: string; raw: unknown };
  storeExternalId: number;
  storeTitle: string;
  actId: string;
  comment: string | null;
}): object {
  return {
    className: DISCARD_CLASS,
    ...(input.number
      ? { documentNumber: input.number, title: input.number }
      : {}),
    invoiceDate: input.invoiceDate,
    customerType: "SPECIAL",
    customerName: input.reason.description,
    discardReason: input.reason.raw,
    store: {
      id: input.storeExternalId,
      title: input.storeTitle,
      className: STORE_CLASS,
    },
    comment: discardComment(input.actId, input.comment),
    processed: false,
    deleted: false,
    external: false,
    transactionRegTime: input.invoiceDate,
    totalSum: 0,
    hasInvoiceItems: false,
    permanent: false,
  };
}

/** product — объект товара из Quick Resto целиком; единица берётся из него. */
export function discardItemBody(product: unknown, quantity: number): object {
  const p =
    product !== null && typeof product === "object"
      ? (product as Record<string, unknown>)
      : {};
  return {
    className: DISCARD_ITEM_CLASS,
    product,
    measureUnit: p.measureUnit ?? null,
    actualAmount: quantity,
    effectiveAmount: 0,
  };
}

/** Шапка акта приготовления: склад выхода и склад расхода — один (`fromStore` = `store`). */
export function cookingInvoiceBody(input: {
  number: string;
  invoiceDate: number;
  storeExternalId: number;
  storeTitle: string;
  actId: string;
  comment: string | null;
}): object {
  const store = () => ({
    id: input.storeExternalId,
    title: input.storeTitle,
    className: STORE_CLASS,
  });
  return {
    className: COOKING_CLASS,
    documentNumber: input.number,
    title: input.number,
    invoiceDate: input.invoiceDate,
    fromStore: store(),
    store: store(),
    comment: discardComment(input.actId, input.comment),
    processed: false,
    deleted: false,
    external: false,
    transactionRegTime: input.invoiceDate,
    totalSum: 0,
    hasInvoiceItems: false,
    permanent: false,
  };
}

/** Выход акта приготовления; расход по техкарте Quick Resto считает сам (без `effectiveAmount`). */
export function cookingItemBody(product: unknown, quantity: number): object {
  const p =
    product !== null && typeof product === "object"
      ? (product as Record<string, unknown>)
      : {};
  return {
    className: COOKING_ITEM_CLASS,
    product,
    measureUnit: p.measureUnit ?? null,
    actualAmount: quantity,
  };
}
