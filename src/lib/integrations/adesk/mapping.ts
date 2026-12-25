/**
 * Соответствие справочников Adesk нашим. Здесь только предложения: связывает и создаёт база
 * (`adesk_links_save`) после того, как владелец посмотрел список и нажал «Сохранить».
 */
export type LinkKind = "account" | "category" | "contractor";
export type AdeskItem = {
  adesk_id: number;
  name: string;
  /** Вид статьи или валюта счёта: связывать можно только с таким же. */
  group: string;
  inn: string | null;
  operations: number;
  last_date: string | null;
};
export type OurItem = {
  id: string;
  name: string;
  group: string;
  inn: string | null;
  /** У статьи — куда в Adesk уходят выплаты зарплаты, у счёта — с чем он связан. */
  adesk_id: number | null;
  /** Записи Adesk, которые уже связаны с нашей: их имена и ИНН тоже говорят, кто это. */
  linked?: { name: string; inn: string | null }[];
};

/** Выбор строки: наша запись, новая запись (по номеру Adesk, чьё имя и ИНН она получит) или «без». */
export type Choice = `id:${string}` | `new:${number}` | "none";
/**
 * `loose` — имя совпало без вида, пояснений и прозвищ; `many` — подходят несколько, выбирает человек;
 * `unread` — ИНН прочитать не удалось; `stale` — прежняя связь оказалась неверной.
 */
export type Reason = "inn" | "name" | "loose" | "payout" | "alias" | "similar" | "many" | "unread" | "stale" | "new";
export type Proposal = { choice: Choice | null; reason: Reason };
const MANY: Proposal = { choice: null, reason: "many" };

/** Совпадение не точное: посмотреть глазами до сохранения. */
export const needsLook = (reason: Reason) => reason !== "inn" && reason !== "name" && reason !== "new";

const LEGAL = /(^|[^a-zа-я])(общество с ограниченной ответственностью|публичное акционерное общество|акционерное общество|индивидуальный предприниматель|ооо|оао|зао|пао|ао|ип)(?=[^a-zа-я]|$)/g;
const strip = (s: string) => s.replace(LEGAL, "$1 ").replace(/торговый дом/g, "тд").replace(/[^a-zа-я0-9]+/g, "");
const lower = (name: string) => name.toLocaleLowerCase("ru").replace(/ё/g, "е");
/** Имя из одних знаков или одного вида («ИП», «???») сравниваем как есть: пустой ключ совпал бы с любым таким же. */
const asIs = (name: string) => lower(name).trim();
/** Имя целиком, с пояснениями: без вида, кавычек и пробелов. */
const wholeKey = (name: string) => strip(lower(name)) || asIs(name);
const partKey = (name: string) => strip(lower(name).replace(/\([^)]*\)/g, " ")) || strip(lower(name));
/** «ООО "ВОСХОД"» и «Восход (Чай)» → «восход»: без вида, кавычек, пояснений в скобках, пробелов и знаков. */
export function nameKey(name: string): string {
  return partKey(name) || asIs(name);
}
/** «Восход / Sunrise (Чай)»: имя слева от черты, остальное — другие его имена. */
export function nameKeys(name: string): { main: string; aliases: string[] } {
  const [main, ...rest] = name.split("/").map(partKey).filter(Boolean);
  return { main: main ?? asIs(name), aliases: rest };
}
/** «Прочий доход» и «Прочие доходы» → «проч дохо». */
const stem = (name: string) => lower(name).split(/[^a-zа-я0-9]+/).filter(Boolean).map((w) => w.slice(0, 4)).join(" ") || asIs(name);

/** У статей и счетов пояснение в скобках — часть имени: «Кредиты (Банк А)» и «Кредиты (Банк Б)» разные. */
const fullKey = (name: string) => lower(name).replace(/[^a-zа-я0-9$€₽]+/g, "") || asIs(name);

const byUse = (a: AdeskItem, b: AdeskItem) => b.operations - a.operations || a.adesk_id - b.adesk_id;

export function proposeAccounts(items: AdeskItem[], ours: OurItem[]): Map<number, Proposal> {
  const free = ours.filter((o) => o.adesk_id === null);
  const same = <T extends { group: string; name: string }>(list: T[], a: AdeskItem) => list.filter((o) => o.group === a.group && fullKey(o.name) === fullKey(a.name));
  return new Map(items.map((a) => {
    const found = same(free, a);
    if (!found.length) return [a.adesk_id, { choice: `new:${a.adesk_id}`, reason: "new" }];
    // Счета связываются один к одному и навсегда: из нескольких не выбираем.
    return [a.adesk_id, found.length === 1 && same(items, a).length === 1 ? { choice: `id:${found[0].id}`, reason: "name" } : MANY];
  }));
}

export function proposeCategories(items: AdeskItem[], ours: OurItem[]): Map<number, Proposal> {
  const out = new Map<number, Proposal>();
  const leaders = new Map<string, number>();
  const all = [...items].sort(byUse);
  /** Наши статьи с таким именем; связанные раньше записи Adesk — тоже их имена, но своё имя важнее. */
  const called = (group: string, name: string) => {
    const mine = ours.filter((o) => o.group === group), key = fullKey(name);
    const own = mine.filter((o) => fullKey(o.name) === key);
    return own.length ? own : mine.filter((o) => o.linked?.some((l) => fullKey(l.name) === key));
  };
  for (const a of all) {
    const mine = ours.filter((o) => o.group === a.group);
    const named = called(a.group, a.name);
    const paid = mine.filter((o) => o.adesk_id === a.adesk_id);
    const alike = mine.filter((o) => stem(o.name) === stem(a.name));
    // Выплаты двух должностей уходят в одну статью Adesk: обратно подходит только та, что названа так же.
    if (named.length > 1) out.set(a.adesk_id, MANY);
    else if (named.length) out.set(a.adesk_id, { choice: `id:${named[0].id}`, reason: "name" });
    else if (paid.length) out.set(a.adesk_id, { choice: `id:${paid[0].id}`, reason: "payout" });
    else if (alike.length === 1) out.set(a.adesk_id, { choice: `id:${alike[0].id}`, reason: "similar" });
    else {
      const key = `${a.group} ${fullKey(a.name)}`;
      const first = leaders.get(key);
      out.set(a.adesk_id, first === undefined ? { choice: `new:${a.adesk_id}`, reason: "new" } : { choice: `new:${first}`, reason: "name" });
      if (first === undefined) leaders.set(key, a.adesk_id);
    }
  }
  // «Закрытие смены - Банк» при живой статье «Закрытие смены»: счёт и так виден в операции.
  for (const a of all) {
    const p = out.get(a.adesk_id)!;
    const cut = a.name.search(/ [-–—] /);
    if (p.reason !== "new" || cut < 0) continue;
    const head = a.name.slice(0, cut);
    const base = all.find((b) => b !== a && b.group === a.group && fullKey(b.name) === fullKey(head));
    const known = called(a.group, head);
    const choice = base ? out.get(base.adesk_id)!.choice : known.length === 1 ? (`id:${known[0].id}` as const) : null;
    if (choice) out.set(a.adesk_id, { choice, reason: "alias" });
  }
  // Главная запись сама присоединилась к другой — её повторы вместе с ней.
  for (const [id, p] of out) {
    const choice = followChoice(id, (x) => out.get(x)?.choice);
    if (choice !== p.choice) out.set(id, { choice, reason: "alias" });
  }
  return out;
}

/**
 * Контрагенты: сначала наш по ИНН, затем по имени, затем повторы внутри Adesk. Два разных ИНН в одну
 * запись не сводятся никогда. Другое имя («Sunrise» у «Восход / Sunrise») — только когда
 * подходит ровно один. Имя, совпавшее не целиком, помечается: проверяет человек.
 */
export function proposeContractors(items: AdeskItem[], ours: OurItem[]): Map<number, Proposal> {
  type Group = { choice: Choice; inns: Set<string>; mains: Set<string>; aliases: Set<string>; whole: Set<string>; forms: Set<string> };
  const groups: Group[] = [];
  const out = new Map<number, Proposal>();
  const fits = (g: Group, inn: string | null) => !inn || !g.inns.size || g.inns.has(inn);
  const learn = (g: Group, name: string, inn: string | null, main = true) => {
    const k = nameKeys(name), form = legalForm(name, null);
    if (inn) g.inns.add(inn);
    if (main && k.main) g.mains.add(k.main);
    for (const x of k.aliases) g.aliases.add(x);
    g.whole.add(wholeKey(name));
    if (form !== "OTHER") g.forms.add(form);
  };
  const group = (choice: Choice): Group => {
    const g: Group = { choice, inns: new Set(), mains: new Set(), aliases: new Set(), whole: new Set(), forms: new Set() };
    groups.push(g);
    return g;
  };
  const add = (g: Group, a: AdeskItem, reason: Reason) => {
    out.set(a.adesk_id, { choice: g.choice, reason });
    learn(g, a.name, a.inn, reason !== "alias");
  };
  /** Имя то же целиком и вид не спорит. «ИП Восход» и «ООО Восход» — повод посмотреть. */
  const byName = (g: Group, a: AdeskItem): Reason => {
    const form = legalForm(a.name, null);
    return g.whole.has(wholeKey(a.name)) && (form === "OTHER" || !g.forms.size || g.forms.has(form)) ? "name" : "loose";
  };
  for (const o of ours) {
    const g = group(`id:${o.id}`);
    learn(g, o.name, o.inn);
    for (const l of o.linked ?? []) learn(g, l.name, l.inn);
  }
  // С ИНН — первыми: имя и реквизиты новой записи берутся у них, а безымянные повторы к ним присоединяются.
  const sorted = [...items].sort((a, b) => Number(!a.inn) - Number(!b.inn) || byUse(a, b));
  const left: AdeskItem[] = [];
  for (const a of sorted) {
    if (!a.inn) { left.push(a); continue; }
    const main = nameKeys(a.name).main;
    const same = groups.filter((g) => g.inns.has(a.inn!));
    if (same.length) { if (same.length === 1) add(same[0], a, "inn"); else out.set(a.adesk_id, MANY); continue; }
    const named = groups.filter((g) => main && g.mains.has(main) && fits(g, a.inn));
    // Наш без ИНН, а подходят две организации с разными ИНН: которая из них он, неизвестно.
    const rivals = named.length === 1 && items.some((b) => b.inn && b.inn !== a.inn && nameKeys(b.name).main === main);
    if (named.length > 1 || rivals) { out.set(a.adesk_id, MANY); continue; }
    add(named[0] ?? group(`new:${a.adesk_id}`), a, named[0] ? byName(named[0], a) : "new");
  }
  // Имя с пояснением через черту — раньше: по нему находятся короткие прозвища.
  left.sort((a, b) => Number(nameKeys(b.name).aliases.length > 0) - Number(nameKeys(a.name).aliases.length > 0) || byUse(a, b));
  for (const a of left) {
    const k = nameKeys(a.name);
    const named = groups.filter((g) => k.main && g.mains.has(k.main));
    if (named.length > 1) { out.set(a.adesk_id, MANY); continue; }
    if (named.length) { add(named[0], a, byName(named[0], a)); continue; }
    const known = groups.filter((g) => (k.main && g.aliases.has(k.main)) || k.aliases.some((x) => g.mains.has(x)));
    if (known.length === 1) { add(known[0], a, "alias"); continue; }
    add(group(`new:${a.adesk_id}`), a, "new");
  }
  return out;
}

export const propose = { account: proposeAccounts, category: proposeCategories, contractor: proposeContractors };

/** Вид по названию или полному имени из реквизитов. */
export function legalForm(name: string, legalName: string | null): "OOO" | "IP" | "PAO" | "AO" | "OTHER" {
  for (const s of [name, legalName ?? ""]) {
    const n = s.trim().toLocaleLowerCase("ru");
    if (/^(ооо|общество с ограниченной ответственностью)([^а-я]|$)/.test(n)) return "OOO";
    if (/^(ип|индивидуальный предприниматель)([^а-я]|$)/.test(n)) return "IP";
    if (/^(пао|публичное акционерное общество)([^а-я]|$)/.test(n)) return "PAO";
    if (/^(ао|зао|акционерное общество)([^а-я]|$)/.test(n)) return "AO";
  }
  return "OTHER";
}

/** Наличные, расчётный с номером или прочее: вид счёта Adesk различает только так. */
export function accountType(data: Record<string, unknown>): "cash" | "checking" | "fund" {
  return data.type === 1 ? "cash" : typeof data.number === "string" && /^\d{20}$/.test(data.number) ? "checking" : "fund";
}

/**
 * Повторы идут за главной записью: «Вместе с Л», когда самой Л выбрали другое, значит то же, что у Л.
 * `own` — собственный выбор строки. Замкнутый круг сводится к одной записи — с меньшим номером.
 */
export function followChoice(id: number, own: (id: number) => Choice | null | undefined): Choice | null {
  const seen: number[] = [];
  for (let at = id; ; ) {
    const choice = own(at);
    if (!choice?.startsWith("new:")) return choice ?? null;
    const next = Number(choice.slice(4));
    if (next === at) return choice;
    if (seen.includes(next)) return `new:${Math.min(at, ...seen.slice(seen.indexOf(next)))}`;
    seen.push(at);
    at = next;
  }
}

export type SaveGroup = { adesk_ids: number[]; choice: Choice };
/** Строки с одним выбором — одной группой: на неё создаётся одна запись. */
export function groupChoices(rows: { adesk_id: number; choice: Choice }[]): SaveGroup[] {
  const groups = new Map<string, SaveGroup>();
  for (const r of rows) {
    const g = groups.get(r.choice);
    if (g) g.adesk_ids.push(r.adesk_id);
    else groups.set(r.choice, { adesk_ids: [r.adesk_id], choice: r.choice });
  }
  return [...groups.values()];
}
