import { pluralRu } from "../format/plural.ts";
import { normalizePhone } from "../format/phone.ts";
import type { GuestHit } from "./map.ts";
import { tableFit, type TableFit } from "./capacity.ts";
import { busySpans, fitsTable, spanOverlaps } from "./status.ts";
import { formatClock, formatDuration } from "./time.ts";
import type { Channel, HallReservation, HallTable } from "./types.ts";

/**
 * «Новая бронь» в четыре шага (Гость → Когда → Стол → Детали): даты, варианты
 * времени и подбор столов. Минуты — рабочего дня (01:30 → 1530).
 */

/**
 * Часы для вариантов времени — как ось таймлайна (14:00–03:00): своих часов
 * работы у заведения пока нет. Время вне них можно ввести руками.
 */
export const OPEN_MIN = 14 * 60;
export const CLOSE_MIN = 27 * 60;
/** Шаг вариантов «Придут в». */
export const START_STEP_MIN = 30;
/** Последний вариант «Придут в» — за час до закрытия (02:00). */
/** Последнее время прихода: за час до закрытия. Позже резерв не предлагается. */
export const LAST_START_MIN = CLOSE_MIN - 60;
/** Сегодня можно записать бронь, начавшуюся до 5 минут назад (гость уже подъезжает). */
export const START_GRACE_MIN = 5;
/** До следующей брони меньше часа — «впритык», подпись жёлтая. */
export const TIGHT_GAP_MIN = 60;
export const DEFAULT_DURATION_MIN = 180;
const DURATIONS = [60, 90, 120, 150, 180, 240, 300];

const WEEKDAY = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
const MONTH_GEN = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const MONTH_NOM = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];

const utc = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
const iso = (d: Date) => d.toISOString().slice(0, 10);

export function addDays(date: string, n: number): string {
  const d = utc(date);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
}

/** Сколько дней от `from` до `to` (`to` позже — положительное). */
export function daysBetween(from: string, to: string): number {
  return Math.round((utc(to).getTime() - utc(from).getTime()) / 86_400_000);
}

/** Минуты рабочего дня `from` → минуты рабочего дня `to` (тот же момент). */
export function shiftDayMinutes(min: number, from: string, to: string): number {
  return min - daysBetween(from, to) * 1440;
}

/** «сегодня», «завтра», «сб, 12 декабря». */
export function dayLabel(date: string, today: string): string {
  const diff = daysBetween(today, date);
  if (diff === 0) return "сегодня";
  if (diff === 1) return "завтра";
  const d = utc(date);
  return `${WEEKDAY[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTH_GEN[d.getUTCMonth()]}`;
}

/** «12 дек» — короткая дата на кнопке «Другая», когда выбран день за пределами недели. */
export function shortDate(date: string): string {
  const d = utc(date);
  return `${d.getUTCDate()} ${MONTH_GEN[d.getUTCMonth()].slice(0, 3)}`;
}

export type DayChip = { date: string; top: string; day: number };

/** Семь дней кнопками: «Сегодня», «Завтра», дальше день недели; снизу число. */
export function weekChips(today: string): DayChip[] {
  return Array.from({ length: 7 }, (_, i) => {
    const date = addDays(today, i);
    const d = utc(date);
    return { date, top: i === 0 ? "Сегодня" : i === 1 ? "Завтра" : WEEKDAY[d.getUTCDay()], day: d.getUTCDate() };
  });
}

/** Месяц календаря — «2026-12». */
export const monthOf = (date: string) => date.slice(0, 7);

export function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return iso(d).slice(0, 7);
}

/** «Декабрь 2026». */
export function monthTitle(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return `${MONTH_NOM[m - 1]} ${y}`;
}

/** Клетки месяца с понедельника: `null` — пустая клетка до первого числа. */
export function monthCells(month: string): ({ date: string; day: number } | null)[] {
  const first = utc(`${month}-01`);
  const lead = (first.getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const cells: ({ date: string; day: number } | null)[] = Array.from({ length: lead }, () => null);
  for (let day = 1; day <= days; day++) cells.push({ date: `${month}-${String(day).padStart(2, "0")}`, day });
  return cells;
}

export type TimeOption = { value: number; label: string; hint?: string };

/**
 * «Придут в»: каждые 30 минут с 14:00 до 02:00; сегодня — с ближайшего
 * получаса (`nowMin` — минуты этого рабочего дня; null — другой день).
 */
export function startOptions(nowMin: number | null): TimeOption[] {
  const from = nowMin === null ? OPEN_MIN : Math.max(OPEN_MIN, Math.ceil(nowMin / START_STEP_MIN) * START_STEP_MIN);
  const out: TimeOption[] = [];
  for (let m = from; m <= LAST_START_MIN; m += START_STEP_MIN) out.push({ value: m, label: formatClock(m) });
  return out;
}

/** Время прихода подходит: сегодня — не раньше, чем 5 минут назад. */
export function startAllowed(min: number, nowMin: number | null): boolean {
  return nowMin === null || min >= nowMin - START_GRACE_MIN;
}

/**
 * «Продолжительность»: 1–5 часов и «До закрытия»; у каждого варианта —
 * время ухода («до 23:00»), когда известно начало.
 */
export function durationOptions(startMin: number | null): TimeOption[] {
  const out: TimeOption[] = DURATIONS.map((v) => ({
    value: v,
    label: formatDuration(v),
    hint: startMin === null ? undefined : `до ${formatClock(startMin + v)}`,
  }));
  if (startMin !== null) {
    const toClose = CLOSE_MIN - startMin;
    if (toClose > 30 && toClose <= 600 && !DURATIONS.includes(toClose)) {
      out.push({ value: toClose, label: "До закрытия", hint: `до ${formatClock(CLOSE_MIN)} · ${formatDuration(toClose)}` });
    }
  }
  return out;
}

export type ContactKind = "phone" | "telegram" | "whatsapp" | "instagram";

/** Гость новой брони: найденный в базе или новый (имя обязательно, контакт — нет). */
export type BookingGuest =
  | { kind: "existing"; guest: GuestHit }
  | { kind: "new"; name: string; contactKind: ContactKind; contact: string };

/**
 * «Новый гость» из строки поиска: телефон — в контакт (телефоном), «@логин» —
 * в контакт Telegram, остальное — в имя.
 */
export function newGuestFromQuery(query: string): Extract<BookingGuest, { kind: "new" }> {
  const q = query.trim();
  if (q.startsWith("@")) return { kind: "new", name: "", contactKind: "telegram", contact: q };
  if (/^[+\d][\d\s()-]{5,}$/.test(q)) return { kind: "new", name: "", contactKind: "phone", contact: q };
  return { kind: "new", name: q, contactKind: "phone", contact: "" };
}

/** Контакт нового гостя можно сохранить: пусто или (для телефона) полный номер. */
export function contactValid(kind: ContactKind, contact: string): boolean {
  const c = contact.trim();
  if (!c) return true;
  return kind === "phone" ? normalizePhone(c) !== null : c.length <= 200;
}

/** Гость для команды `create`: `{ id }` или минимальная карточка. */
export function guestInput(g: BookingGuest): { id: string } | { name: string; contactKind: ContactKind | null; contact: string | null } {
  if (g.kind === "existing") return { id: g.guest.id };
  const contact = g.contact.trim();
  return {
    name: g.name.trim(),
    contactKind: contact ? g.contactKind : null,
    contact: contact ? (g.contactKind === "phone" ? normalizePhone(contact) ?? contact : contact) : null,
  };
}

/** Откуда бронь по контакту нового гостя: Telegram → Telegram, иначе звонок. */
export function channelForContact(kind: string | null): Exclude<Channel, "walk_in"> {
  return kind === "telegram" || kind === "whatsapp" || kind === "instagram" ? kind : "call";
}

/** «стол 3» / «столы 2, 5». */
export function tablesLabel(tables: Pick<HallTable, "code">[]): string {
  return tables.length > 1 ? `столы ${tables.map((t) => t.code).join(", ")}` : `стол ${tables[0]?.code ?? ""}`;
}

export type BookingQuery = {
  startMin: number;
  durationMin: number;
  partySize: number;
  console: boolean;
  vip: boolean;
  nowMin?: number;
  /**
   * Свой период для стола (`tableBounds`): у правки брони оставшиеся столы держат
   * прежний since, новые — с «сейчас». Нет — промежуток запроса для всех столов.
   */
  periodFor?: (tableId: string) => { startMin: number; endMin: number };
};

/** Запрос для одного стола: его период из `periodFor` или общий. */
function queryFor(q: BookingQuery, tableId: string): BookingQuery {
  if (!q.periodFor) return q;
  const p = q.periodFor(tableId);
  return { ...q, startMin: p.startMin, durationMin: p.endMin - p.startMin };
}

export type FitRow = {
  table: HallTable;
  /** Следующая бронь стола после ухода гостей; null — свободен до закрытия. */
  nextStartMin: number | null;
  /** Каким по счёту любимым столом гостя идёт этот (1–3); null — не любимый или гостям мал. */
  favouriteRank: number | null;
  /** Как компания садится за стол: по размеру, большой стол, тесно (см. `tableFit`). */
  fit: TableFit;
  /** До следующей брони меньше часа. */
  tight: boolean;
};
export type UnfitRow = {
  table: HallTable;
  reason: "small" | "busy" | "no_console" | "not_vip";
  /** Как у свободных: занятый, но подходящий по размеру любимый стол метку сохраняет. */
  favouriteRank: number | null;
  /**
   * Бронь, с которой пересекается время (для «занят 19:00–22:00 · Марина»);
   * `overstay` — засиделись после конца брони: «занят с 19:00 · время вышло».
   */
  busy?: { reservationId: string; from: number; to: number; overstay: boolean };
};
export type TablePair = { tables: [HallTable, HallTable]; capacity: number };
export type TableRanking = { fit: FitRow[]; pairs: TablePair[]; unfit: UnfitRow[] };

// По размеру — первыми; тесно (подставить стул) — раньше большого стола: большой стол
// держим для больших компаний, чтобы не терять гостей.
const FIT_ORDER: Record<TableFit, number> = { sized: 0, crowded: 1, roomy: 2, over: 3 };

/**
 * Столы на шаге «Стол»: свободные на весь промежуток (`fitsTable`) — любимые
 * столы гостя по порядку (только вмещающие гостей), потом «по размеру», «тесно», «большой стол», внутри — меньшие; закрытые в этот день и
 * архивные не предлагаются вовсе. Если ни один свободный стол не вмещает
 * гостей — пары соседних столов зала (`tablePairs`). Остальные — «Не
 * подходят» с причиной.
 */
export function rankTables(
  tables: HallTable[], rs: HallReservation[], q: BookingQuery, favTableIds: readonly string[] = [],
): TableRanking {
  const usable = tables.filter((t) => !t.archived && !t.closedToday);
  const end = q.startMin + q.durationMin;
  const fit: FitRow[] = [];
  const unfit: UnfitRow[] = [];
  const rankOf = (table: HallTable) => {
    const i = favTableIds.indexOf(table.id);
    return i < 0 || tableFit(table, q.partySize) === "over" ? null : i + 1;
  };
  for (const table of usable) {
    const tq = queryFor(q, table.id);
    const f = fitsTable(table, rs, tq);
    if (f.ok) {
      fit.push({
        table,
        nextStartMin: f.nextStartMin,
        favouriteRank: rankOf(table),
        fit: tableFit(table, q.partySize),
        tight: f.nextStartMin !== null && f.nextStartMin - end < TIGHT_GAP_MIN,
      });
      continue;
    }
    if (f.reason === "closed") continue;
    const row: UnfitRow = { table, reason: f.reason, favouriteRank: rankOf(table) };
    if (f.reason === "busy") {
      const b = rs
        .flatMap((x) => busySpans(x, table.id, q.nowMin))
        .filter((x) => spanOverlaps(x, tq.startMin, tq.startMin + tq.durationMin))
        .sort((x, y) => x.from - y.from)[0];
      if (b) row.busy = { reservationId: b.reservationId, from: b.from, to: b.to, overstay: b.overstay };
    }
    unfit.push(row);
  }
  const favOrder = (row: FitRow) => row.favouriteRank ?? favTableIds.length + 1;
  fit.sort((a, b) =>
    favOrder(a) - favOrder(b)
    || FIT_ORDER[a.fit] - FIT_ORDER[b.fit]
    || a.table.comfortGuests - b.table.comfortGuests
    || a.table.maxGuests - b.table.maxGuests
    || a.table.sortOrder - b.table.sortOrder);
  const pairs = fit.length === 0 && q.partySize > 1 ? tablePairs(usable, rs, q) : [];
  return { fit, pairs, unfit };
}

/**
 * Пары соседних столов (по порядку в зале), свободных на весь промежуток,
 * которые вместе вмещают гостей; PlayStation и VIP — если есть хотя бы у
 * одного стола пары. Сначала самые тесные по вместимости, не больше трёх.
 */
export function tablePairs(tables: HallTable[], rs: HallReservation[], q: BookingQuery, limit = 3): TablePair[] {
  const byHall = new Map<string, HallTable[]>();
  for (const t of tables) {
    if (t.archived || t.closedToday) continue;
    byHall.set(t.hallId, [...(byHall.get(t.hallId) ?? []), t]);
  }
  const free = (t: HallTable) => fitsTable(t, rs, { ...queryFor(q, t.id), partySize: 1, console: false, vip: false }).ok;
  const out: (TablePair & { order: number })[] = [];
  let order = 0;
  for (const list of byHall.values()) {
    const sorted = [...list].sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code, "ru", { numeric: true }));
    for (let i = 0; i + 1 < sorted.length; i++) {
      const a = sorted[i];
      const b = sorted[i + 1];
      const capacity = a.maxGuests + b.maxGuests;
      if (capacity < q.partySize || !free(a) || !free(b)) continue;
      if (q.console && !a.console && !b.console) continue;
      if (q.vip && !a.isVip && !b.isVip) continue;
      out.push({ tables: [a, b], capacity, order: order++ });
    }
  }
  return out
    .sort((x, y) => x.capacity - y.capacity || x.order - y.order)
    .slice(0, limit)
    .map(({ tables: pair, capacity }) => ({ tables: pair, capacity }));
}

/**
 * Столы, которые можно отметить: свободные подходящие, столы предложенных пар и
 * «Не подходят» по размеру или пожеланиям — для мероприятия на несколько столов
 * (вместимость тогда — по сумме, `selectionProblem`). Занятые не выбираются никогда.
 */
export function selectableIds(r: TableRanking): Set<string> {
  return new Set([
    ...r.fit.map((x) => x.table.id),
    ...r.pairs.flatMap((p) => p.tables.map((t) => t.id)),
    ...r.unfit.filter((x) => x.reason !== "busy").map((x) => x.table.id),
  ]);
}

/** Выбор после обновления списка: занятые с тех пор столы снимаются. */
export function keepSelection(ids: readonly string[], r: TableRanking): string[] {
  const ok = selectableIds(r);
  return ids.filter((id) => ok.has(id));
}

/**
 * Почему выбор столов нельзя зарезервировать; null — можно. Один стол — как
 * раньше: только подходящий. Несколько (мероприятие) — любые свободные, если
 * вместе по максимуму вмещают гостей.
 */
export function selectionProblem(selected: readonly HallTable[], r: TableRanking, partySize: number): string | null {
  if (selected.length === 0) return "Выберите стол";
  const busy = selected.find((t) => r.unfit.some((u) => u.table.id === t.id && u.reason === "busy"));
  if (busy) return `Стол ${busy.code} занят — снимите его или выберите другой`;
  if (selected.length === 1) {
    const t = selected[0];
    return r.fit.some((x) => x.table.id === t.id) ? null : `Стол ${t.code} не подходит — выберите другой или добавьте ещё столы`;
  }
  const seats = selected.reduce((sum, t) => sum + t.maxGuests, 0);
  return seats < partySize ? `За выбранными столами ${seats} ${pluralRu(seats, "место", "места", "мест")} — гостей больше` : null;
}

/**
 * Строки шага «Стол» по залам: залы по порядку, пустые не отдаются; стол без известного зала — в
 * конце. `favouriteFirst` — залы с любимыми столами гостя поднимаются наверх (лучший — первым).
 */
export function groupByHall<T extends { table: HallTable; favouriteRank?: number | null }>(
  rows: readonly T[], halls: readonly { id: string; name: string; sortOrder: number }[],
  { favouriteFirst = false }: { favouriteFirst?: boolean } = {},
): { hall: { id: string; name: string }; rows: T[] }[] {
  const ordered = [...halls].sort((a, b) => a.sortOrder - b.sortOrder);
  const known = new Set(ordered.map((h) => h.id));
  const groups = ordered.map((h) => ({ hall: { id: h.id, name: h.name }, rows: rows.filter((x) => x.table.hallId === h.id) }));
  groups.push({ hall: { id: "other", name: "Другие столы" }, rows: rows.filter((x) => !known.has(x.table.hallId)) });
  const shown = groups.filter((g) => g.rows.length > 0);
  if (!favouriteFirst) return shown;
  const best = (g: { rows: T[] }) => Math.min(...g.rows.map((x) => x.favouriteRank ?? Number.MAX_SAFE_INTEGER));
  return shown.sort((a, b) => best(a) - best(b));
}

/**
 * Выбор при возврате на шаг «Стол» (сменили время или гостей): один стол, который
 * больше не подходит, заменяется лучшим, как раньше; несколько столов (мероприятие)
 * хостес выбрала сама — снимаются только занятые (оставшийся стол не подменяется);
 * пусто — лучший стол.
 */
export function reentrySelection(ids: readonly string[], r: TableRanking): string[] {
  const kept = keepSelection(ids, r);
  if (kept.length === 0) return defaultSelection(r);
  if (ids.length === 1 && !r.fit.some((x) => x.table.id === kept[0])) return defaultSelection(r);
  return kept;
}

/** Выбор при первом показе шага: первый подходящий стол или первая пара. */
export function defaultSelection(r: TableRanking): string[] {
  if (r.fit[0]) return [r.fit[0].table.id];
  if (r.pairs[0]) return r.pairs[0].tables.map((t) => t.id);
  return [];
}
