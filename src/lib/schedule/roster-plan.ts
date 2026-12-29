/**
 * Прочитанный график (roster-text.ts) → смены: какие это даты, кто эти люди,
 * в какой шаблон ставить и что мешает. Чистый модуль без обращений к серверу.
 */
import type { RosterDay } from "./roster-text.ts";
import { normalizeName } from "./roster-text.ts";
import { sortTemplates, type SortableTemplate } from "./template-order.ts";
import { DAY_NAMES, templateTimesFor, type TemplateVariant } from "./template-times.ts";
import { addDays, dayLabel } from "./utils.ts";

// ── Даты ─────────────────────────────────────────────────────────────────

const MONTHS_GENITIVE = [
  "января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря",
];
/** Начало графика может быть чуть в прошлом: сообщение прислали 3-го, а первый день — 1-е. */
const PAST_DAYS = 7;
/** Число упало сильнее чем на столько — список перешёл в следующий месяц («31, 1»). */
const ROLLOVER = 15;

export type DatedRow = {
  key: string;
  /** null — такого числа в месяце нет. */
  date: string | null;
  people: string[];
  notes: string[];
};

const iso = (month: number, day: number) =>
  `${Math.floor(month / 12)}-${String((month % 12) + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
const monthOf = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
const daysInMonth = (month: number) => new Date(Date.UTC(Math.floor(month / 12), (month % 12) + 1, 0)).getUTCDate();
export const isoWeekday = (date: string) => ((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;

/** Номер месяца (год × 12 + месяц) каждой строки до сдвига. */
function rowMonths(days: readonly RosterDay[], today: string): number[] {
  const now = monthOf(today);
  let previous: { month: number; day: number } | null = null;
  return days.map((d) => {
    let month: number;
    if (d.month !== null) {
      // Год не читаем: графики присылают на ближайшие недели.
      const base = Math.floor(now / 12) * 12 + d.month - 1;
      month = [base - 12, base, base + 12].reduce((a, b) => (Math.abs(b - now) < Math.abs(a - now) ? b : a));
    } else if (previous) month = previous.month + (previous.day - d.day >= ROLLOVER ? 1 : 0);
    else month = d.day <= daysInMonth(now) && iso(now, d.day) >= addDays(today, -PAST_DAYS) ? now : now + 1;
    previous = { month, day: d.day };
    return month;
  });
}

/** Месяц первого дня («2027-01») — его и показывает выбор месяца. */
export function rosterMonth(days: readonly RosterDay[], today: string): string {
  return iso(rowMonths(days, today)[0] ?? monthOf(today), 1).slice(0, 7);
}
/** На сколько месяцев сдвинуть график, чтобы его первый день попал в выбранный месяц. */
export const monthShiftTo = (days: readonly RosterDay[], today: string, month: string) =>
  monthOf(`${month}-01`) - monthOf(`${rosterMonth(days, today)}-01`);

/** Строки с датами по порядку; две строки одного дня складываются. */
export function dateRoster(days: readonly RosterDay[], today: string, monthShift = 0): DatedRow[] {
  const months = rowMonths(days, today);
  const rows = new Map<string, DatedRow>();
  days.forEach((d, index) => {
    const month = months[index] + monthShift;
    const exists = d.day <= daysInMonth(month);
    const key = iso(month, d.day);
    const notes = [...d.notes];
    if (!exists) notes.unshift(`Даты «${d.day} ${MONTHS_GENITIVE[month % 12]}» не бывает`);
    else if (d.weekday && d.weekday !== isoWeekday(key))
      notes.unshift(`В сообщении ${DAY_NAMES[d.weekday - 1]}, а ${dayLabel(key)} — ${DAY_NAMES[isoWeekday(key) - 1]}`);
    const row = rows.get(key);
    if (row) {
      row.people = [...new Set([...row.people, ...d.people])];
      row.notes = [...new Set([...row.notes, ...notes])];
    } else rows.set(key, { key, date: exists ? key : null, people: [...new Set(d.people)], notes });
  });
  return [...rows.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/** Дни без строки: дырки внутри графика и, если он почти на месяц, хвост месяца. */
export function missingDays(dates: readonly string[]): string[] {
  if (!dates.length) return [];
  const have = new Set(dates);
  const sorted = [...have].sort();
  const first = sorted[0];
  let last = sorted[sorted.length - 1];
  if (last >= addDays(first, 20)) last = iso(monthOf(last), daysInMonth(monthOf(last)));
  const missing: string[] = [];
  for (let date = first; date <= last; date = addDays(date, 1)) if (!have.has(date)) missing.push(date);
  return missing;
}

// ── Люди ─────────────────────────────────────────────────────────────────

export type RosterPerson = {
  /** user_id или `payroll:<id>` подменного. */
  id: string;
  first: string;
  last: string;
  /** Бывший подменный: подходит, только если больше никого. */
  former?: boolean;
};
export type PersonMatch = {
  id: string | null;
  /** false — имя подошло не буква в букву или выбрано из нескольких. */
  sure: boolean;
  options: string[];
};

const SHORT_NAMES = [
  "александр саша саня шура", "александра саша шура", "алексей леша алеша", "анастасия настя", "анатолий толя",
  "андрей андрюха", "анна аня", "антон тоха", "артем тема", "борис боря", "валентина валя", "валерия лера",
  "василий вася", "виктор витя", "виктория вика", "владимир вова володя", "владислав влад", "вячеслав слава",
  "георгий гоша жора", "григорий гриша", "даниил данила данил даня", "дарья даша", "денис ден", "дмитрий дима димон митя",
  "евгений женя", "евгения женя", "екатерина катя", "елена лена", "елизавета лиза", "иван ваня", "илья илюха",
  "ирина ира", "константин костя", "ксения ксюша", "людмила люда", "максим макс", "маргарита рита", "мария маша",
  "михаил миша", "надежда надя", "наталья наталия наташа натали", "николай коля", "ольга оля", "павел паша",
  "петр петя", "полина поля", "роман рома", "руслан рус", "светлана света", "семен сема", "сергей сережа серега",
  "софия софья соня", "станислав стас", "степан степа", "тимофей тима", "татьяна таня", "федор федя", "филипп филя",
  "эдуард эдик", "юлия юля", "юрий юра", "яна янина", "ярослав ярик слава",
].map((line) => new Set(line.split(" ")));

const PATRONYMIC = /(ович|евич|ьич|инична|овна|евна|ична)$/;
const parts = (value: string) => normalizeName(value).split(" ").filter(Boolean);

/** 2 — имя совпало, 1 — короткое имя, 0 — другое. */
function firstNameScore(written: string, name: string): number {
  if (written === name) return 2;
  return SHORT_NAMES.some((set) => set.has(written) && set.has(name)) ? 1 : 0;
}
/** «В» и «Волков» — одна фамилия, в какую сторону её ни сократили. */
const sameLast = (written: string, last: string) => last !== "" && (last.startsWith(written) || written.startsWith(last));

function score(written: string[], person: RosterPerson): number {
  const first = parts(person.first)[0] ?? "";
  const last = parts(person.last)[0] ?? "";
  const [a, ...others] = written;
  const extra = others.filter((word) => !PATRONYMIC.test(word))[0];
  const direct = firstNameScore(a, first);
  if (!extra) return direct || (a.length > 2 && a === last ? 2 : 0);
  if (direct) return sameLast(extra, last) ? direct : 0;
  const reversed = firstNameScore(extra, first);
  return reversed && a.length > 1 && sameLast(a, last) ? reversed : 0;
}

/**
 * Кто это. `familiar` — кто уже работал по шаблонам этой группы: из двух
 * Максимов в графике кальянной берём того, кто там работает.
 */
export function matchPerson(name: string, people: readonly RosterPerson[], familiar: ReadonlySet<string>): PersonMatch {
  const written = parts(name);
  if (!written.length) return { id: null, sure: false, options: [] };
  for (const pool of [people.filter((x) => !x.former), people.filter((x) => x.former)]) {
    const scored = pool.map((x) => ({ id: x.id, score: score(written, x) })).filter((x) => x.score > 0);
    if (!scored.length) continue;
    const best = Math.max(...scored.map((x) => x.score));
    const options = scored.filter((x) => x.score === best).map((x) => x.id);
    if (options.length === 1) return { id: options[0], sure: best === 2, options };
    const known = options.filter((x) => familiar.has(x));
    return { id: known.length === 1 ? known[0] : null, sure: false, options };
  }
  return { id: null, sure: false, options: [] };
}

// ── Шаблоны ──────────────────────────────────────────────────────────────

type GroupTemplate = SortableTemplate & { id: string; archived: boolean; variants: TemplateVariant[] };
export type TemplateGroup<T extends GroupTemplate = GroupTemplate> = {
  key: string;
  /** Общее название: «Бармен» у «Бармен · день» и «Бармен · вечер». */
  name: string;
  /** По времени начала: первый человек строки — в первый шаблон. */
  templates: T[];
};
type PastShift = { template_id: string | null; person: string | null };

export function templateGroups<T extends GroupTemplate>(templates: readonly T[]): TemplateGroup<T>[] {
  const groups = new Map<string, TemplateGroup<T>>();
  for (const template of templates) {
    if (template.archived) continue;
    const key = normalizeName(template.name);
    const group = groups.get(key);
    if (group) group.templates.push(template);
    else groups.set(key, { key, name: template.name.trim(), templates: [template] });
  }
  return [...groups.values()]
    .map((group) => ({ ...group, templates: sortTemplates(group.templates, "time") }))
    .sort((a, b) => a.name.localeCompare(b.name, "ru"));
}

export function familiarPeople(group: TemplateGroup | undefined, shifts: readonly PastShift[]): Set<string> {
  const ids = new Set(group?.templates.map((x) => x.id));
  return new Set(shifts.flatMap((s) => (s.person && s.template_id && ids.has(s.template_id) ? [s.person] : [])));
}

/** Чей это график: название шаблона в тексте («барменов»), иначе где эти люди работали чаще. */
export function guessGroup(
  groups: readonly TemplateGroup[],
  text: string,
  people: readonly string[],
  shifts: readonly PastShift[],
): string | null {
  const textWords = parts(text);
  const named = groups.filter((g) => {
    const stem = (parts(g.name)[0] ?? "").slice(0, 5);
    return stem.length >= 3 && textWords.some((word) => word.startsWith(stem));
  });
  if (named.length === 1) return named[0].key;
  const wanted = new Set(people);
  const byTemplate = new Map(groups.flatMap((g) => g.templates.map((x) => [x.id, g.key] as const)));
  const counts = new Map<string, number>();
  for (const s of shifts) {
    const key = s.person && wanted.has(s.person) && s.template_id ? byTemplate.get(s.template_id) : undefined;
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const best = [...counts].sort((a, b) => b[1] - a[1])[0];
  return best?.[0] ?? (groups.length === 1 ? groups[0].key : null);
}

export type Cells = Record<string, string | null>;

/** Люди строки по шаблонам, которые работают в этот день; `extra` — кому шаблона не хватило. */
export function autoCells(date: string, people: readonly (string | null)[], group: TemplateGroup): { cells: Cells; extra: number[] } {
  const open = group.templates.filter((x) => templateTimesFor(x, isoWeekday(date)) !== null);
  return {
    cells: Object.fromEntries(open.map((x, index) => [x.id, people[index] ?? null])),
    extra: people.flatMap((_, index) => (index >= open.length ? [index] : [])),
  };
}

export type CellState =
  | { kind: "empty" | "create" | "same" | "busy" | "twice" }
  /** `by: null` — там открытая смена без сотрудника. */
  | { kind: "taken"; by: string | null };

/** Можно ли поставить смену: те же правила, что проверит сервер. */
export function cellState({ date, templateId, cells, shifts }: {
  date: string;
  templateId: string;
  cells: Cells;
  /** Смены этого дня (или шире) с датой по поясу заведения. */
  shifts: readonly { date: string; template_id: string | null; person: string | null }[];
}): CellState {
  const person = cells[templateId];
  if (!person) return { kind: "empty" };
  const day = shifts.filter((s) => s.date === date);
  const here = day.filter((s) => s.template_id === templateId);
  if (here.some((s) => s.person === person)) return { kind: "same" };
  if (here.length) return { kind: "taken", by: here[0].person };
  if (day.some((s) => s.person === person)) return { kind: "busy" };
  const firstWith = Object.keys(cells).find((key) => cells[key] === person);
  return { kind: firstWith === templateId ? "create" : "twice" };
}
