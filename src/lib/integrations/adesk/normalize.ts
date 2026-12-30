import type { AdeskAccount, AdeskOperation, AdeskPart, AdeskRef, AdeskRequisites } from "./types.ts";

export class AdeskError extends Error {
  kind: "access" | "temporary" | "data";
  retryMinutes: number;
  /** Adesk просит подождать (429): следующие запросы тоже не пройдут. */
  tooMany = false;
  constructor(message: string, kind: "access" | "temporary" | "data", retryMinutes: number) {
    super(message);
    this.name = "AdeskError";
    this.kind = kind;
    this.retryMinutes = retryMinutes;
  }
}

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : null);
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** Незнакомый ответ не угадываем: окно не запишется, прежние данные останутся. В тексте — только имя поля. */
function unclear(field: string): never {
  throw new AdeskError(`Adesk прислал непонятные данные: ${field}. Повторим позже.`, "data", 15);
}
function id(v: unknown, field: string): number {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : unclear(field);
}
const refId = (v: unknown, field: string) => (v === null || v === undefined ? null : id(obj(v)?.id, field));
function day(v: unknown, field: string): string {
  const s = typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : unclear(field);
  const time = Date.parse(s);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === s ? s : unclear(field);
}
/** «24.02.2022» → «2022-02-24»: у счетов Adesk нет даты в формате ISO. */
export function ruDay(v: unknown): string | null {
  const m = typeof v === "string" ? /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(v) : null;
  return m ? day(`${m[3]}-${m[2]}-${m[1]}`, "дата") : null;
}
function money(v: unknown, field: string): string {
  return typeof v === "string" && /^-?\d{1,12}(\.\d{1,2})?$/.test(v) ? v : unclear(field);
}
function positive(v: unknown, field: string): string {
  const s = money(v, field);
  return /[1-9]/.test(s) && !s.startsWith("-") ? s : unclear(field);
}
/** Копейки целым числом: дробные суммы в JS не складываем. */
export function cents(s: string): number {
  const [whole, part = ""] = s.replace("-", "").split(".");
  return (s.startsWith("-") ? -1 : 1) * (Number(whole) * 100 + Number(part.padEnd(2, "0")));
}

/** Только непустое: у обычной операции подробностей нет вовсе. */
function details(o: Raw): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (o.isCommitment === true) out.commitment = true;
  if (o.hasAccrual === true) out.accrual = true;
  if (o.confirmAccrual === false) out.accrual_unconfirmed = true;
  if (o.isPeriodic === true) out.periodic = true;
  if (typeof o.vat === "string" && /[1-9]/.test(o.vat)) Object.assign(out, { vat: o.vat, vat_percent: o.vatPercent ?? null });
  if (typeof o.exchangeRate === "number" && o.exchangeRate !== 1 && o.exchangeRate !== 0) out.exchange_rate = o.exchangeRate;
  if (Array.isArray(o.tags) && o.tags.length) out.tags = o.tags;
  if (o.hasAttachments === true) out.attachments = true;
  const unit = obj(o.business_unit);
  if (unit) out.business_unit = { id: unit.id ?? null, name: unit.name ?? null };
  return out;
}

/** Номер и дата в тексте ошибки: иначе такую операцию в Adesk не найти. */
export function normalizeOperation(raw: unknown): AdeskOperation {
  try {
    return parseOperation(raw);
  } catch (e) {
    const o = obj(raw);
    if (!(e instanceof AdeskError) || typeof o?.id !== "number") throw e;
    const date = typeof o.dateIso === "string" && /^\d{4}-\d{2}-\d{2}$/.test(o.dateIso) ? ` от ${o.dateIso.split("-").reverse().join(".")}` : "";
    throw new AdeskError(`${e.message} Операция ${o.id}${date}.`, e.kind, e.retryMinutes);
  }
}

function parseOperation(raw: unknown): AdeskOperation {
  const o = obj(raw) ?? unclear("операция");
  const account = obj(o.bankAccount) ?? unclear("счёт операции");
  const transfer = o.isTransfer === true;
  if (o.type !== 1 && o.type !== 2) unclear("вид операции");
  if (typeof o.isPlanned !== "boolean") unclear("признак плана");
  const amount = positive(o.amount, "сумма операции");
  let parts: AdeskPart[] | null = null;
  if (o.isSplitted === true) {
    if (!Array.isArray(o.parts) || !o.parts.length) unclear("части разбитой операции");
    parts = (o.parts as unknown[]).map((x) => {
      const p = obj(x) ?? unclear("часть операции");
      return { amount: money(p.amount, "сумма части"), accrual_date: day(p.relatedDateIso ?? o.relatedDateIso, "дата начисления части"), category: refId(p.category, "статья части"), contractor: refId(p.contractor, "контрагент части"), details: details(p) };
    });
    if (parts.reduce((sum, p) => sum + cents(p.amount), 0) !== cents(amount)) unclear("сумма частей");
  }
  return {
    adesk_id: id(o.id, "номер операции"),
    operation_date: day(o.dateIso, "дата операции"),
    accrual_date: day(o.relatedDateIso ?? o.dateIso, "дата начисления"),
    direction: o.type === 1 ? "income" : "expense",
    amount,
    currency: text(account.currency) || unclear("валюта"),
    bank_account: id(account.id, "счёт операции"),
    // У перевода вместо статьи только подпись без номера.
    category: transfer ? null : refId(o.category, "статья"),
    contractor: refId(o.contractor, "контрагент"),
    project: refId(o.project, "проект"),
    description: text(o.description),
    is_planned: o.isPlanned as boolean,
    transfer_id: transfer ? id(o.transferId, "номер перевода") : null,
    paired_id: transfer ? id(o.pairedTransactionId, "вторая сторона перевода") : null,
    parts,
    details: details(o),
  };
}

export function normalizeAccount(raw: unknown): AdeskAccount {
  const a = obj(raw) ?? unclear("счёт");
  if (a.status !== "open" && a.status !== "closed") unclear("состояние счёта");
  return {
    adesk_id: id(a.id, "номер счёта"),
    name: text(a.name) || "Без названия",
    currency: text(a.currency) || unclear("валюта счёта"),
    closed: a.status === "closed",
    initial_amount: money(a.initialAmount ?? "0", "начальный остаток"),
    amount: money(a.amount, "остаток счёта"),
    data: { type: a.type ?? null, number: a.number ?? null, bank: a.bankName ?? null, legal_entity: obj(a.legalEntity)?.id ?? null, initial_date: ruDay(a.initialAmountDate), first_date: ruDay(a.firstTransactionDate), excluded: a.isExcludedFromBusinessMoney === true },
  };
}

/** Что берём из справочников. Остатки и время правки не берём: они меняются сами по себе. */
const REF_FIELDS = {
  category: ["type", "kind", "isOwnerTransfer", "isProductPurchase", "isSystem", "isArchived", "pnlSection", "systemicName", "description"],
  contractor: ["description"],
  legal_entity: ["fullName", "inn", "kpp"],
  project: ["type", "description", "isFinished", "isArchived"],
} as const;

export function normalizeRef(kind: AdeskRef["kind"], raw: unknown): AdeskRef {
  const r = obj(raw) ?? unclear("справочник");
  const data: Record<string, unknown> = {};
  for (const f of REF_FIELDS[kind]) if (r[f] !== null && r[f] !== undefined && r[f] !== "") data[f] = r[f];
  const group = kind === "category" ? obj(r.group) : kind === "contractor" ? obj(r.category) : null;
  if (group) data.group = { id: group.id ?? null, name: group.name ?? null };
  return { kind, adesk_id: id(r.id, "номер в справочнике"), name: text(r.name) || "Без названия", data };
}

/** Контрольные цифры ИНН. Опечатка в Adesk не должна ни объединить двух контрагентов, ни попасть в наш справочник. */
export function innValid(inn: string): boolean {
  if (!/^(\d{10}|\d{12})$/.test(inn)) return false;
  const d = [...inn].map(Number);
  const check = (weights: number[]) => (weights.reduce((s, w, i) => s + w * d[i], 0) % 11) % 10;
  return Number(inn) > 0 && (d.length === 10
    ? check([2, 4, 10, 3, 5, 9, 4, 6, 8]) === d[9]
    : check([7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === d[10] && check([3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === d[11]);
}

/** У контрагента бывает несколько реквизитов. Разные ИНН — непонятно, кто это: не выбираем. Номера счетов не берём. */
export function normalizeRequisites(contractor: number, body: Raw): AdeskRequisites {
  if (!Array.isArray(body.requisites)) unclear("реквизиты контрагента");
  const list = (body.requisites as unknown[]).map((r) => obj(r) ?? unclear("реквизиты контрагента"));
  const known = list.filter((r) => innValid(text(r.inn)));
  if (new Set(known.map((r) => text(r.inn))).size > 1) unclear("у контрагента несколько ИНН");
  const best = known[0] ?? list[0];
  if (!best) return { adesk_id: contractor, inn: null, kpp: null, legal_name: null };
  return { adesk_id: contractor, inn: known.length ? text(best.inn) : null, kpp: /^\d{4}[\dA-Z]{2}\d{3}$/.test(text(best.kpp)) ? text(best.kpp) : null, legal_name: text(best.name) || null };
}
