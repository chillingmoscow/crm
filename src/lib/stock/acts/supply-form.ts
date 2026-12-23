// Форма приходной накладной: поставщик, номер с бумаги, склад, НДС и позиции с суммами.
// Правила без React: их проверяет node --test. Сервер и база проверяют то же ещё раз.

import type { StockActCard } from "./card.ts";
import {
  MAX_COMMENT,
  parseActQuantity,
  quantityText,
  readLine,
  readPhotos,
  readWhen,
  UUID,
  whenIssue,
  type ActFormPhoto,
  type ActFormProduct,
  type ActWhen,
} from "./form.ts";
import { parseMoneyCents, supplyTotals } from "./supply-money.ts";

export const MAX_SUPPLY_LINES = 100;
export const MAX_SUPPLY_NUMBER = 50;
/** 100 млн ₽ — предел строки в базе. */
const MAX_AMOUNT_CENTS = 10_000_000_000;

export type SupplyFormLine = {
  key: string;
  product: ActFormProduct;
  /** Как набрал человек: «0,35». */
  quantity: string;
  /** Сумма с НДС, как набрал человек: «1 234,50». */
  amount: string;
  /** Своя ставка строки; null — как у всей накладной. */
  vatRate: number | null;
};

export type SupplyForm = {
  /** Ключ запроса — на открытую форму, не на ввод. */
  requestKey: string;
  actId: string | null;
  revision: number | null;
  supplierId: string | null;
  number: string;
  noNumber: boolean;
  /** Выбранные дата и время; null — сейчас, а у правки — прежние. */
  when: ActWhen | null;
  occurredAt: string | null;
  /** null — не выбирали: как в прошлой накладной поставщика. */
  storeId: number | null;
  vatRate: number | null;
  lines: SupplyFormLine[];
  photos: ActFormPhoto[];
  comment: string;
};

export type SupplyFormOptions = {
  /** Сначала те, от кого недавно привозили, дальше по алфавиту. */
  suppliers: Array<{ externalId: string; title: string; recent: boolean }>;
  stores: Array<{ externalId: number; title: string }>;
  rates: number[];
  /** Склад и ставка прошлой накладной поставщика. */
  defaults: Record<string, { storeExternalId: number | null; vatRate: number | null }>;
  defaultStoreId: number | null;
  /** Человек проводит накладные: в форме есть «Сохранить и провести». */
  canPost: boolean;
  timezone: string;
};

export function emptySupplyForm(requestKey: string): SupplyForm {
  return {
    requestKey,
    actId: null,
    revision: null,
    supplierId: null,
    number: "",
    noNumber: false,
    when: null,
    occurredAt: null,
    storeId: null,
    vatRate: null,
    lines: [],
    photos: [],
    comment: "",
  };
}

/** Склад накладной: выбранный, иначе — прошлой накладной поставщика, склад актов, единственный. */
export function supplyStore(form: SupplyForm, options: SupplyFormOptions): number | null {
  const known = (id: number | null | undefined) =>
    id != null && options.stores.some((s) => s.externalId === id) ? id : null;
  return (
    known(form.storeId) ??
    // Склад правки убрали из заведения: подставить другой молча нельзя, выбирает человек.
    (form.actId
      ? null
      : (known(form.supplierId ? options.defaults[form.supplierId]?.storeExternalId : null) ??
        known(options.defaultStoreId) ??
        (options.stores.length === 1 ? options.stores[0].externalId : null)))
  );
}

/** Ставка накладной: выбранная или прошлой накладной поставщика. Без неё ставку называет человек. */
export function supplyVatRate(form: SupplyForm, options: SupplyFormOptions): number | null {
  const known = (rate: number | null | undefined) => (rate != null && options.rates.includes(rate) ? rate : null);
  return (
    known(form.vatRate) ??
    (form.actId ? null : known(form.supplierId ? options.defaults[form.supplierId]?.vatRate : null))
  );
}

const NO_NUMBER = /^(б[/\\. ]*н\.?|без номера)$/i;

/** Что не так с номером; null — в порядке. */
export function supplyNumberIssue(form: Pick<SupplyForm, "number" | "noNumber">): string | null {
  if (form.noNumber) return null;
  const number = form.number.trim();
  if (!number) return "Укажите номер накладной";
  if (NO_NUMBER.test(number)) return "Нет номера — отметьте «Без номера», номер даст Quick Resto";
  return number.length > MAX_SUPPLY_NUMBER ? `Номер — не длиннее ${MAX_SUPPLY_NUMBER} символов` : null;
}

export function lineAmountCents(line: SupplyFormLine): number | null {
  const cents = parseMoneyCents(line.amount);
  return cents === null || cents > MAX_AMOUNT_CENTS ? null : cents;
}

/** Почему нельзя сохранить: текст у кнопки или null. По порядку полей формы. */
export function supplyBlocker(form: SupplyForm, options: SupplyFormOptions, now: number): string | null {
  if (!form.supplierId) return "Выберите поставщика";
  if (!options.suppliers.some((s) => s.externalId === form.supplierId))
    return "Поставщика больше нет в Quick Resto — выберите другого";
  const number = supplyNumberIssue(form);
  if (number) return number;
  const when = whenIssue(form.when, options.timezone, now);
  if (when) return when.replace("Дата акта", "Дата накладной");
  if (supplyStore(form, options) === null) return "Выберите склад";
  const rate = supplyVatRate(form, options);
  if (rate === null) return "Выберите НДС";
  if (form.lines.length === 0) return "Добавьте позицию";
  for (const line of form.lines) {
    if (parseActQuantity(line.quantity) === null)
      return `${line.product.name}: ${line.quantity.trim() ? "проверьте количество" : "укажите количество"}`;
    if (lineAmountCents(line) === null)
      return `${line.product.name}: ${line.amount.trim() ? "проверьте сумму" : "укажите сумму"}`;
    if (line.vatRate !== null && !options.rates.includes(line.vatRate)) return `${line.product.name}: выберите НДС`;
  }
  return form.comment.length > MAX_COMMENT ? `Комментарий — не длиннее ${MAX_COMMENT} символов` : null;
}

/** Итог по тому, что уже введено: его сверяют с бумагой, пока форма открыта. */
export function supplyFormTotals(form: SupplyForm, rate: number | null): { amountCents: number; vatCents: number | null } {
  const lines = form.lines.flatMap((line) => {
    const amountCents = lineAmountCents(line);
    return amountCents === null ? [] : [{ amountCents, vatRate: line.vatRate ?? rate }];
  });
  const known = lines.flatMap((l) => (l.vatRate === null ? [] : [{ amountCents: l.amountCents, vatRate: l.vatRate }]));
  return {
    amountCents: lines.reduce((sum, l) => sum + l.amountCents, 0),
    vatCents: known.length === lines.length ? supplyTotals(known).vatCents : null,
  };
}

/** Строки для сохранения (форма уже проверена `supplyBlocker`). */
export function toSupplyLines(form: SupplyForm, rate: number) {
  return form.lines.map((line) => ({
    productId: line.product.id,
    quantity: parseActQuantity(line.quantity)!,
    amountCents: lineAmountCents(line)!,
    vatRate: line.vatRate ?? rate,
  }));
}

export function supplyFormHasInput(form: SupplyForm): boolean {
  return (
    form.supplierId !== null ||
    form.number.trim() !== "" ||
    form.noNumber ||
    form.when !== null ||
    form.storeId !== null ||
    form.vatRate !== null ||
    form.lines.length > 0 ||
    form.photos.length > 0 ||
    form.comment.trim() !== ""
  );
}

/** Копейки для поля суммы: «1234,5» → «1234,50», целые — без копеек. */
export function amountText(cents: number): string {
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2).replace(".", ",");
}

/** Самая частая ставка строк — ставка накладной; у остальных строк ставка своя. */
function commonRate(rates: number[]): number | null {
  const counts = new Map<number, number>();
  for (const rate of rates) counts.set(rate, (counts.get(rate) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

export function supplyFormFromCard(card: StockActCard, requestKey: string): SupplyForm {
  const supply = card.supply;
  const vatRate = commonRate(card.lines.flatMap((l) => (l.vatRate === null ? [] : [l.vatRate])));
  return {
    requestKey,
    actId: card.id,
    revision: card.revision,
    supplierId: supply?.supplierExternalId || null,
    number: supply?.number ?? "",
    noNumber: !supply?.number,
    when: null,
    occurredAt: card.occurredAt,
    storeId: supply?.storeExternalId ?? null,
    vatRate,
    lines: card.lines.map((l) => ({
      key: l.id,
      product: {
        id: l.productId,
        name: l.name,
        kind: l.productKind,
        unitName: l.unitName,
        groupName: null,
        photoUrl: l.catalogPhotoUrl,
        photoFullUrl: l.catalogPhotoFullUrl,
      },
      quantity: quantityText(l.quantity),
      amount: amountText(l.amountCents ?? 0),
      vatRate: l.vatRate === vatRate ? null : l.vatRate,
    })),
    photos: card.photos,
    comment: card.comment ?? "",
  };
}

/** Форма из черновика (обновление приложения, закрытое окно). Чужое или испорченное — null. */
export function readSupplyDraft(raw: unknown): SupplyForm | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Record<string, unknown>;
  if (typeof d.requestKey !== "string" || !UUID.test(d.requestKey) || !Array.isArray(d.lines)) return null;
  const actId = typeof d.actId === "string" && UUID.test(d.actId) ? d.actId : null;
  const revision = Number.isSafeInteger(d.revision) && Number(d.revision) > 0 ? Number(d.revision) : null;
  if (actId && revision === null) return null;
  const rate = (v: unknown) => (typeof v === "number" && v >= 0 && v < 100 ? v : null);
  return {
    requestKey: d.requestKey,
    actId,
    revision: actId ? revision : null,
    supplierId: typeof d.supplierId === "string" ? d.supplierId.slice(0, 50) : null,
    number: typeof d.number === "string" ? d.number.slice(0, MAX_SUPPLY_NUMBER) : "",
    noNumber: d.noNumber === true,
    when: readWhen(d.when),
    occurredAt: typeof d.occurredAt === "string" && Number.isFinite(Date.parse(d.occurredAt)) ? d.occurredAt : null,
    storeId: Number.isSafeInteger(d.storeId) ? Number(d.storeId) : null,
    vatRate: rate(d.vatRate),
    lines: d.lines.slice(0, MAX_SUPPLY_LINES).flatMap((item, i) => {
      const line = readLine(item, `l${i}`);
      if (!line?.product) return [];
      const { amount, vatRate } = item as Record<string, unknown>;
      return [
        {
          key: line.key,
          product: line.product,
          quantity: line.quantity,
          amount: typeof amount === "string" ? amount.slice(0, 20) : "",
          vatRate: rate(vatRate),
        },
      ];
    }),
    photos: readPhotos(d.photos),
    comment: typeof d.comment === "string" ? d.comment.slice(0, MAX_COMMENT) : "",
  };
}
