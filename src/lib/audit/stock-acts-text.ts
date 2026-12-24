// Фразы журнала актов из Sheerly (`stock.acts.*`, миграции 526, 533, 537 и src/lib/stock/acts/runtime.ts)
// и отметок оплаты накладных (`stock.supplies.*`, миграция 541).
// Номер, позиции, причину и комментарий записи несут с 537; у более старых — только «Позиций: N».
// Чистый модуль без JSX: его гоняет node --test, разметку добавляет stock-acts.tsx.
// Автора действия ставит лента перед фразой («Система» для событий без автора); «(а)» согласует
// с полом автора gender.ts.

import { formatInventoryQuantity } from "../format/amount.ts";
import { docNumber } from "../format/number.ts";
import { formatComponentQuantity } from "../stock/acts/form.ts";
import { formatCents, vatLabel } from "../stock/acts/supply-money.ts";

export const STOCK_ACT_VERBS = [
  "created",
  "updated",
  "deleted",
  "rejected",
  "payer_set",
  "posted",
  "unposted",
  "send_failed",
  "post_failed",
  "settings_saved",
] as const;
export type StockActVerb = (typeof STOCK_ACT_VERBS)[number];

export const STOCK_ACT_AUDIT_CODES: string[] = [
  ...STOCK_ACT_VERBS.map((v) => `stock.acts.${v}`),
  "stock.supplies.paid",
  "stock.supplies.unpaid",
];

const KINDS: Record<string, [noun: string, genitive: string]> = {
  writeoff: ["акт списания", "акта списания"],
  cooking: ["акт приготовления", "акта приготовления"],
  processing: ["акт переработки", "акта переработки"],
  supply: ["приходную накладную", "приходной накладной"],
};

export type StockActPhrase = { text: string; lines: string[] };

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function plural(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}

/** Позиций в записи журнала: переработка переносит по 30–40, вся лента уехала бы вниз. */
const SHOWN_ITEMS = 8;

type Item = {
  name: string;
  quantity: number;
  unit: string | null;
  /** Накладная: сумма с НДС и ставка. */
  amountCents: number | null;
  vatRate: number | null;
};

const num = (v: unknown) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));

function itemsOf(v: unknown): Item[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((raw) => {
    const i = (raw ?? {}) as Record<string, unknown>;
    return str(i.name)
      ? [
          {
            name: str(i.name),
            quantity: Number(i.quantity),
            unit: str(i.unit) || null,
            amountCents: num(i.amountCents),
            vatRate: num(i.vatRate),
          },
        ]
      : [];
  });
}

/** «2,5 кг», у накладной — «2,5 кг, 1 234,50 ₽, НДС 10 %». */
function amount(i: Item): string {
  if (i.amountCents === null) return formatComponentQuantity(i.quantity, i.unit);
  // В бумаге накладной — килограммы, граммы приготовлений здесь мешали бы сверять.
  const quantity = formatInventoryQuantity(i.quantity, i.unit);
  const vat = i.vatRate === null ? "" : i.vatRate === 0 ? ", без НДС" : `, НДС ${vatLabel(i.vatRate)}`;
  return `${quantity}, ${formatCents(i.amountCents)}${vat}`;
}

const isSupply = (d: Record<string, unknown>) => !!str(d.supplier);
const total = (d: Record<string, unknown>) => (num(d.amountCents) === null ? "" : formatCents(num(d.amountCents)!));

function capped(lines: string[]): string[] {
  if (lines.length <= SHOWN_ITEMS) return lines;
  const rest = lines.length - SHOWN_ITEMS;
  return [...lines.slice(0, SHOWN_ITEMS), `И ещё ${rest} ${plural(rest, "позиция", "позиции", "позиций")}`];
}

/** «2026-12-23 18:05» (часы заведения) → «23.12.2026, 18:05». */
function wallDate(v: unknown): string {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}:\d{2})$/.exec(str(v));
  return m ? `${m[3]}.${m[2]}.${m[1]}, ${m[4]}` : "";
}

/** «2026-12-23» → «23.12.2026». */
function plainDate(v: unknown): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str(v));
  return m ? `${m[3]}.${m[2]}.${m[1]}` : "";
}

/** Оплата накладной; у снятой отметки дата и счёт — прежние. */
function payment(d: Record<string, unknown>): string[] {
  const rows: Array<[string, string]> = [
    ["Поставщик", str(d.supplier)],
    ["Сумма", total(d)],
    ["Дата оплаты", plainDate(d.paidDate)],
    ["Счёт", str(d.account)],
  ];
  return rows.flatMap(([label, value]) => (value ? [`${label}: ${value}`] : []));
}

/** Содержимое акта: дата, причина, комментарий, позиции. */
function contents(d: Record<string, unknown>): string[] {
  const items = itemsOf(d.items);
  if (items.length === 0) return Number(d.lines) > 0 ? [`Позиций: ${Number(d.lines)}`] : [];
  const field = (label: string, value: string) => (value ? [`${label}: ${value}`] : []);
  return [
    ...field("Поставщик", str(d.supplier)),
    ...field("Сумма", total(d)),
    ...field("Склад", str(d.store)),
    ...field(isSupply(d) ? "Дата накладной" : "Дата акта", wallDate(d.occurredAt)),
    ...field("Причина", str(d.reasonTitle)),
    ...field("Комментарий", str(d.comment)),
    ...capped(items.map((i) => `${i.name} — ${amount(i)}`)),
  ];
}

/** Что поменяла правка; без прежнего содержимого (записи до 537) — нынешнее. */
function edits(d: Record<string, unknown>): string[] {
  if (!d.before || typeof d.before !== "object") return contents(d);
  const was = d.before as Record<string, unknown>;
  const field = (label: string, b: string, a: string) => (a === b ? [] : [`${label}: ${b || "—"} → ${a || "—"}`]);
  // Одна позиция может стоять в акте дважды: сравниваем по порядку среди одноимённых.
  const keyed = (list: Item[]) => {
    const seen = new Map<string, number>();
    return new Map(
      list.map((i) => {
        const n = seen.get(i.name) ?? 0;
        seen.set(i.name, n + 1);
        return [`${i.name}\u0000${n}`, i] as const;
      }),
    );
  };
  const before = keyed(itemsOf(was.items));
  const after = keyed(itemsOf(d.items));
  const items: string[] = [];
  for (const [key, i] of after) {
    const old = before.get(key);
    if (!old) items.push(`Добавлено: ${i.name} — ${amount(i)}`);
    else if (amount(old) !== amount(i)) items.push(`${i.name}: ${amount(old)} → ${amount(i)}`);
  }
  for (const [key, i] of before) if (!after.has(key)) items.push(`Убрано: ${i.name} — ${amount(i)}`);
  const lines = [
    ...field("Поставщик", str(was.supplier), str(d.supplier)),
    ...(isSupply(d) ? field("Номер", str(was.supplierNumber) || "без номера", str(d.supplierNumber) || "без номера") : []),
    ...field("Сумма", total(was), total(d)),
    ...field("Склад", str(was.store), str(d.store)),
    ...field(isSupply(d) ? "Дата накладной" : "Дата акта", wallDate(was.occurredAt), wallDate(d.occurredAt)),
    ...field("Причина", str(was.reasonTitle), str(d.reasonTitle)),
    ...field("Комментарий", str(was.comment), str(d.comment)),
    ...field("Фото", String(Number(was.photos) || 0), String(Number(d.photos) || 0)),
    ...capped(items),
  ];
  return lines.length > 0 ? lines : ["Содержимое не изменилось"];
}

function reasonsChanged(before: unknown, after: unknown): number {
  const map = (v: unknown) => {
    const list = Array.isArray(v) ? v : [];
    return new Map(list.map((r) => [String((r as { externalId?: unknown } | null)?.externalId), JSON.stringify(r)]));
  };
  const b = map(before);
  const a = map(after);
  let n = 0;
  for (const [k, v] of a) if (b.get(k) !== v) n += 1;
  return n;
}

export function stockActPhrase(code: string, d: Record<string, unknown>): StockActPhrase {
  const supply = str(d.kind) === "supply";
  // Накладную узнают по номеру с бумаги, а не по номеру документа Quick Resto.
  const shown = str(d.supplierNumber) || str(d.number);
  const number = shown ? ` ${docNumber(shown)}` : "";
  const [noun, genitive] = (KINDS[str(d.kind)] ?? KINDS.writeoff).map((name) => name + number);
  const text = (t: string, lines: string[] = []): StockActPhrase => ({ text: t, lines });

  switch (code) {
    case "stock.acts.created":
      return text(`${supply ? "внёс(ла)" : "оформил(а)"} ${noun}`, contents(d));
    case "stock.acts.updated":
      return str(d.source) === "quickresto"
        ? text(`заметил(а), что черновик ${genitive} удалён в Quick Resto, отправим ${supply ? "её" : "его"} ещё раз`)
        : text(`изменил(а) ${noun} до проведения`, edits(d));
    case "stock.acts.deleted":
      return text(
        str(d.source) === "quickresto"
          ? `заметил(а), что черновик ${genitive} удалён в Quick Resto`
          : `удалил(а) ${noun} до проведения`,
        contents(d),
      );
    case "stock.acts.rejected": {
      const reason = str(d.reason);
      return text(`отклонил(а) ${noun}`, [
        ...(reason ? [`Причина: ${reason}`] : []),
        // Причина списания рядом с причиной отказа путала бы — здесь только позиции.
        ...contents({ items: d.items }),
      ]);
    }
    case "stock.acts.payer_set": {
      const before = str(d.before);
      const after = str(d.after);
      if (!after) return text(`снял(а) разнесение ${genitive}`, before ? [`Было: ${before}`] : []);
      return text(`разнес(ла) ${noun}: ${after}`, before ? [`${before} → ${after}`] : []);
    }
    case "stock.acts.posted": {
      const payer = str(d.payer);
      if (str(d.source) === "quickresto") return text(`заметил(а), что ${noun} ${supply ? "провели" : "проведён"} в Quick Resto`, contents(d));
      return text(`провёл(а) ${noun}`, [...(payer ? [`Кто платит: ${payer}`] : []), ...contents(d)]);
    }
    case "stock.acts.unposted":
      return text(
        str(d.source) === "quickresto"
          ? `заметил(а), что проведение ${genitive} отменено в Quick Resto`
          : `отменил(а) проведение ${genitive}`,
      );
    case "stock.supplies.paid":
      return text(
        str(d.source) === "quickresto"
          ? `заметил(а), что накладную${number} отметили оплаченной в Quick Resto`
          : `отметил(а) накладную${number} оплаченной`,
        payment(d),
      );
    case "stock.supplies.unpaid":
      return text(
        str(d.source) === "quickresto"
          ? `заметил(а), что отметку об оплате накладной${number} сняли в Quick Resto`
          : `снял(а) отметку об оплате накладной${number}`,
        payment(d),
      );
    case "stock.acts.send_failed": {
      const error = str(d.error);
      return text(`не смог(ла) отправить ${noun} в Quick Resto${supply ? "" : ", отправим ещё раз"}`, error ? [`Ответ: ${error}`] : []);
    }
    case "stock.acts.post_failed": {
      const error = str(d.error);
      return text(
        d.stage === "posted" ? `не смог(ла) отменить проведение ${genitive}` : `не смог(ла) провести ${noun}`,
        [...(error ? [`Ответ: ${error}`] : []), ...contents({ items: d.items })],
      );
    }
    case "stock.acts.settings_saved": {
      const before = (d.before ?? {}) as Record<string, unknown>;
      const after = (d.after ?? {}) as Record<string, unknown>;
      // Шаблоны переработки — отдельный блок настроек и отдельная запись журнала.
      if ("processingTemplates" in after) {
        const names = (v: unknown) => (Array.isArray(v) ? v.map((t) => str((t as { name?: unknown } | null)?.name)).filter(Boolean) : []);
        const list = names(after.processingTemplates);
        return text("изменил(а) шаблоны переработки", [list.length ? `Шаблоны: ${list.join(", ")}` : "Шаблонов нет"]);
      }
      const lines: string[] = [];
      if (JSON.stringify(before.defaultStore) !== JSON.stringify(after.defaultStore)) lines.push("Склад по умолчанию изменён");
      if (JSON.stringify(before.categoryRules) !== JSON.stringify(after.categoryRules)) lines.push("Исключения по категориям изменены");
      const n = reasonsChanged(before.reasons, after.reasons);
      if (n > 0) lines.push(`Причины списания: изменено ${n} ${plural(n, "причина", "причины", "причин")}`);
      return text("изменил(а) настройки актов списания", lines);
    }
    default:
      return text("изменил(а) акт");
  }
}
