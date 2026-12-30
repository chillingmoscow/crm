/** Тела запросов Quick Resto для актов списания, приготовления и переработки (проверены на проде). */
export const DISCARD_CLASS =
  "ru.edgex.quickresto.modules.warehouse.documents.discard.DiscardInvoice";
export const DISCARD_ITEM_CLASS =
  "ru.edgex.quickresto.modules.warehouse.documents.items.common.InvoiceItem";
export const COOKING_CLASS =
  "ru.edgex.quickresto.modules.warehouse.documents.cooking.CookingInvoice";
export const COOKING_ITEM_CLASS =
  "ru.edgex.quickresto.modules.warehouse.documents.items.cooking.CookingItem";
export const PROCESSING_CLASS =
  "ru.edgex.quickresto.modules.warehouse.documents.processing.ProcessingInvoice";
export const PROCESSING_COMPONENT_CLASS =
  "ru.edgex.quickresto.modules.warehouse.documents.items.processing.components.ProcessingComponent";
export const PROCESSING_RESULT_CLASS =
  "ru.edgex.quickresto.modules.warehouse.documents.items.processing.ProcessingInvoiceItem";
export const STORE_CLASS =
  "ru.edgex.quickresto.modules.warehouse.store.Store";

/** Сколько знаков id акта хватает, чтобы узнать его среди актов аккаунта. */
const CODE_LENGTH = 8;
/** Метка нового вида — в конце: «Разбит гостями (Sheerly af08a11b)». */
const MARKER = /\s*\(Sheerly ([^\s()]+)\)\s*$/;
/** Метка актов, отправленных до 29.12.2026, — в начале: «Sheerly:<id целиком> Разбит гостями». */
const OLD_MARKER = /^\s*Sheerly:(\S+)\s*/;

/** Код акта в комментарии Quick Resto: по нему находим документ, если ответ на создание потерялся. */
export function actMarker(actId: string): string {
  return actId.slice(0, CODE_LENGTH);
}

/** Комментарий акта Quick Resto: комментарий сотрудника и метка. */
export function discardComment(actId: string, comment: string | null): string {
  return [comment?.trim(), `(Sheerly ${actMarker(actId)})`].filter(Boolean).join(" ");
}

/** Код акта из комментария документа (`actMarker`), в том числе из метки прежнего вида. */
export function findMarker(comment: string | null): string | null {
  if (!comment) return null;
  const own = MARKER.exec(comment);
  if (own) return own[1];
  const old = OLD_MARKER.exec(comment);
  return old ? actMarker(old[1]) : null;
}

/** Комментарий документа без метки: сравнивать его можно с актом, отправленным с меткой любого вида. */
export function commentNote(comment: string): string {
  return (MARKER.test(comment) ? comment.replace(MARKER, "") : comment.replace(OLD_MARKER, "")).trim();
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

/** Начало комментария акта переработки. */
export const categoryNote = (category: string) => `[${category}]`;

/**
 * Комментарий акта переработки: категория, комментарий сотрудника и метка. По категории
 * отправка узнаёт свой документ среди найденных по метке: склады у них одни и те же.
 */
export function processingComment(actId: string, category: string, comment: string | null): string {
  return discardComment(actId, [categoryNote(category), comment?.trim()].filter(Boolean).join(" "));
}

/** Шапка акта переработки: `fromStore` — откуда, `store` — куда. */
export function processingInvoiceBody(input: {
  number: string;
  invoiceDate: number;
  fromStore: { externalId: number; title: string };
  toStore: { externalId: number; title: string };
  actId: string;
  category: string;
  comment: string | null;
}): object {
  const store = (s: { externalId: number; title: string }) => ({
    id: s.externalId,
    title: s.title,
    className: STORE_CLASS,
  });
  return {
    className: PROCESSING_CLASS,
    documentNumber: input.number,
    title: input.number,
    invoiceDate: input.invoiceDate,
    fromStore: store(input.fromStore),
    store: store(input.toStore),
    comment: processingComment(input.actId, input.category, input.comment),
    extraExpenses: 0,
    processed: false,
    deleted: false,
    external: false,
    transactionRegTime: input.invoiceDate,
    totalSum: 0,
    hasInvoiceItems: false,
    permanent: false,
  };
}

/** Строка акта переработки: что ушло (`out`) или результат (`in`) — он забирает всю себестоимость. */
export function processingItemBody(product: unknown, quantity: number, role: "out" | "in"): object {
  const p =
    product !== null && typeof product === "object"
      ? (product as Record<string, unknown>)
      : {};
  return {
    className: role === "in" ? PROCESSING_RESULT_CLASS : PROCESSING_COMPONENT_CLASS,
    product,
    measureUnit: p.measureUnit ?? null,
    actualAmount: quantity,
    effectiveAmount: quantity,
    ...(role === "in" ? { percentCostPriceSum: 100 } : {}),
  };
}
