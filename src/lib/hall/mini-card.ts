import { rankTables, type FitRow, type TableRanking, type TimeOption } from "./booking.ts";
import { tableFit } from "./capacity.ts";
import { formatTimer, seatedTimer } from "./card.ts";
import { tableBounds } from "./table-period.ts";
import type { GuestPrefKind } from "./map.ts";
import { businessDayEndMin, dayMinutesToIso, formatClock, parseClock } from "./time.ts";
import type { HallReservation, HallTable } from "./types.ts";

/**
 * Мини-карточка брони в «Зале» (прототип `hostess-floor.html`): сводка
 * «сидят», варианты продления, подбор стола для пересадки и правка брони
 * командой `update`. Минуты — рабочего дня (01:30 → 1530).
 */

/** Подпись группы анкеты в «Что важно знать». */
export const PREF_LABEL: Record<GuestPrefKind, string> = {
  personality: "Тип личности",
  hobbies: "Хобби",
  alcohol: "Алкоголь",
  mobility: "Перемещения",
};

/** Больше база не примет (`crm_hall_int`, durationMin до 900). */
export const MAX_DURATION_MIN = 900;

export type SeatedSummary = {
  /** Сколько сидят: «1:23». */
  elapsed: string;
  /** «из 2:30 · пришли в 19:34» или «+0:20 сверх резерва». */
  line: string;
  over: boolean;
  /** Прошедшая доля брони для полоски, 0..1. */
  progress: number;
  /** Полоска: обычная, жёлтая за 15 минут до конца, красная после. */
  tone: "normal" | "warning" | "danger";
};

/** «Сидят» в сводке: таймер от прихода, срок брони и время прихода, полоска срока. */
export function seatedSummary(r: HallReservation, nowMin: number): SeatedSummary {
  const t = seatedTimer(r, nowMin);
  const arrived = r.arrivedMin ?? r.startMin;
  return {
    elapsed: t.elapsed,
    line: t.over ? t.rest : `из ${formatTimer(r.durationMin)} · пришли в ${formatClock(arrived)}`,
    over: t.over,
    progress: t.progress,
    tone: t.over ? "danger" : t.ending ? "warning" : "normal",
  };
}

/** Ближайшая бронь на столах этой брони после её начала — «дальше бронь в 22:00». */
export function nextOnTables<R extends HallReservation>(r: HallReservation, rs: R[]): R | null {
  return rs
    .filter((o) => o.id !== r.id && o.state === "booked" && o.startMin >= r.startMin && o.tableIds.some((id) => r.tableIds.includes(id)))
    .sort((a, b) => a.startMin - b.startMin)[0] ?? null;
}

/** Шаг вариантов «Ушли в». */
const DEPARTURE_STEP_MIN = 15;

export type DepartureWindow = {
  min: number;
  max: number;
  /** По умолчанию — конец брони (в пределах окна). */
  initial: number;
  options: TimeOption[];
  /** Набранное «0130» → минуты дня, если попадает в окно; иначе null. */
  parse: (text: string) => number | null;
};

/**
 * «Закрыть стол» в прошедшем дне — когда гости ушли. Не раньше прихода и
 * момента, с которого бронь держит свой стол (пересадка, `tableSinceMin`), не
 * позже «сейчас» (`nowMin` — минуты того дня) и конца того рабочего дня: время
 * вводят часами дня (`parseClock`). По умолчанию — конец брони. null — выбрать
 * нечего. Минуты рабочего дня; период стола от ухода база считает сама
 * (`crm_hall_table_bounds`).
 */
export function departureWindow(r: HallReservation, nowMin: number, dayStartHour: number): DepartureWindow | null {
  if (r.state !== "seated") return null;
  const since = Object.values(r.tableSinceMin ?? {}).filter((m): m is number => m !== null);
  const min = Math.max(r.arrivedMin ?? r.startMin, ...since);
  // Граница — как у базы: раньше конца рабочего дня брони (минутой раньше начала следующего).
  const max = Math.min(nowMin, businessDayEndMin(dayStartHour) - 1);
  if (min > max) return null;
  const end = r.startMin + r.durationMin;
  const initial = Math.min(max, Math.max(min, end));
  const values = new Set([min, initial, max]);
  for (let m = Math.ceil(min / DEPARTURE_STEP_MIN) * DEPARTURE_STEP_MIN; m <= max; m += DEPARTURE_STEP_MIN) values.add(m);
  const hint = (m: number) =>
    m === end ? "конец резерва" : m === (r.arrivedMin ?? r.startMin) ? "пришли" : m === nowMin ? "сейчас" : undefined;
  const options = [...values].sort((a, b) => a - b).map((m) => ({ value: m, label: formatClock(m), hint: hint(m) }));
  return {
    min, max, initial, options,
    parse: (text) => {
      const m = parseClock(text, dayStartHour);
      return m !== null && m >= min && m <= max ? m : null;
    },
  };
}

export type ExtendOption = { label: string; durationMin: number };

/**
 * Конец, от которого продлевают: срок брони, а если засиделись — «сейчас»:
 * продление в прошлое база не примет («Новое время окончания уже прошло»).
 */
export function extendBase(r: HallReservation, nowMin: number | null): number {
  const end = r.startMin + r.durationMin;
  return r.state === "seated" && nowMin !== null ? Math.max(end, nowMin) : end;
}

/** «+30 мин» и «+1 ч» от конца брони или от «сейчас» у засидевшихся; больше 900 мин база не примет. */
export function extendOptions(r: HallReservation, nowMin: number | null = null): ExtendOption[] {
  const base = extendBase(r, nowMin) - r.startMin;
  return [
    { label: "+30 мин", durationMin: base + 30 },
    { label: "+1 ч", durationMin: base + 60 },
  ].filter((o) => o.durationMin <= MAX_DURATION_MIN);
}

/**
 * Столы для «Пересадить»: свободные на период, который бронь возьмёт на новом
 * столе, — по тому же правилу, что и база (`tableBounds` с since = «сейчас»:
 * сидящих — с момента пересадки, бронь, время которой идёт, — тоже). Чужая
 * занятость — по строкам базы (`busySpans`). Сидящих пересаживают сейчас: стол
 * проверяется хотя бы на минуту «сейчас»: занятый сидящими (и засидевшимися) —
 * в конце списка с пометкой `shared`, пересадка туда — с вопросом (499). Столы самой брони
 * не предлагаются. `wants` — пожелания к столу (PlayStation, VIP): по умолчанию
 * не проверяются (как у «Пересадить»); перенос резерва перетаскиванием их учитывает.
 */
export function moveRanking(
  tables: HallTable[], rs: HallReservation[], r: HallReservation, nowMin: number, favTableIds: readonly string[] = [],
  wants: { console: boolean; vip: boolean } = { console: false, vip: false },
): TableRanking {
  const p = tableBounds(r, nowMin);
  const durationMin = r.state === "seated" ? Math.max(1, p.to - p.from) : p.to - p.from;
  const rank = (occupancy: HallReservation[]) => rankTables(tables.filter((t) => !r.tableIds.includes(t.id)), occupancy, {
    startMin: p.from, durationMin, partySize: r.partySize, console: wants.console, vip: wants.vip, nowMin,
  }, favTableIds);
  const others = rs.filter((o) => o.id !== r.id);
  const ranking = rank(others);
  // Сидящих можно подсадить и за занятый стол (499): такие столы — в конце, с пометкой.
  if (r.state !== "seated") return ranking;
  // Следующий резерв и «тесно» считаются без сидящих — по одним резервам.
  const calm = rank(others.filter((o) => o.state !== "seated")).fit;
  const shared: FitRow[] = ranking.unfit.flatMap((u) => u.reason !== "busy" ? [] : [{
    ...(calm.find((f) => f.table.id === u.table.id)
      ?? { table: u.table, nextStartMin: null, favouriteRank: null, fit: tableFit(u.table, r.partySize), tight: false }),
    shared: u.busy,
  }]);
  return { ...ranking, fit: [...ranking.fit, ...shared], unfit: ranking.unfit.filter((u) => u.reason !== "busy") };
}

/**
 * Период каждого стола при «Изменить» — по правилу базы (`tableBounds`,
 * `crm_hall_table_periods`): столы брони держат свой since (`tableSinceMin`,
 * момент — тот же, если бронь переносят на другой день), новые база берёт не
 * раньше «сейчас». `dayShift` переводит минуты дня экрана (там since) в минуты
 * дня брони (`shiftDayMinutes`); `next` и `nowMin` — уже в минутах дня брони.
 */
export function editPeriodFor(
  r: HallReservation, next: { startMin: number; durationMin: number }, nowMin: number,
  dayShift: (screenMin: number) => number = (m) => m,
): (tableId: string) => { startMin: number; endMin: number } {
  const facts = { ...r, startMin: next.startMin, durationMin: next.durationMin };
  return (tableId) => {
    const kept = r.tableIds.includes(tableId);
    const since = kept ? r.tableSinceMin?.[tableId] ?? null : nowMin;
    const b = tableBounds(facts, kept && since !== null ? dayShift(since) : since);
    return { startMin: b.from, endMin: b.to };
  };
}

/**
 * Чья занятость мешает «Изменить» (как в базе, 499): сидящим — ничья; резерву без
 * нового времени — не мешают те, кого уже посадили за его столы; с новым временем
 * — все, как новому резерву. Сам резерв сюда не входит.
 */
export function editOccupancy<R extends HallReservation>(
  r: HallReservation, rs: readonly R[], next: { startMin: number; durationMin: number },
): R[] {
  if (r.state === "seated") return [];
  const others = rs.filter((x) => x.id !== r.id);
  if (next.startMin !== r.startMin || next.durationMin !== r.durationMin) return others;
  // Сидящие за столами резерва не мешают только за этими столами: остальные их столы заняты.
  const kept = (id: string) => r.tableIds.includes(id);
  return others.flatMap((x) => {
    if (x.state !== "seated" || !x.tableIds.some(kept)) return [x];
    const tableIds = x.tableIds.filter((id) => !kept(id));
    return tableIds.length ? [{ ...x, tableIds, stints: x.stints?.filter((s) => !kept(s.tableId)) }] : [];
  });
}

/** Что правится в «Изменить»: шаги «Когда» и «Стол» новой брони. */
export type EditValue = {
  date: string;
  startMin: number;
  durationMin: number;
  partySize: number;
  tableIds: string[];
  console: boolean;
  vip: boolean;
};

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * Вход команды `update`: только изменённое. Время уходит вместе с рабочей
 * датой (база сверит, что оно в неё попадает). `consoleCode` — приставка
 * выбранного стола для пожелания «PlayStation».
 */
export function updateInput(
  before: EditValue, after: EditValue, timezone: string, consoleCode: "ps4" | "ps5" | null = null,
): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  if (after.date !== before.date || after.startMin !== before.startMin) {
    input.startsAt = dayMinutesToIso(after.date, after.startMin, timezone);
    input.businessDate = after.date;
  }
  if (after.durationMin !== before.durationMin) input.durationMin = after.durationMin;
  if (after.partySize !== before.partySize) input.partySize = after.partySize;
  if (!sameSet(after.tableIds, before.tableIds)) input.tableIds = [...after.tableIds].sort();
  if (after.console !== before.console || after.vip !== before.vip) {
    input.wants = after.console || after.vip
      ? { ...(after.console ? { console: consoleCode ?? "ps5" } : {}), ...(after.vip ? { vip: true } : {}) }
      : null;
  }
  return input;
}

/** Что правка показывает в «бронь изменили с другого устройства». */
export type EditField = "time" | "duration" | "party" | "tables" | "wants";
export const EDIT_FIELD_LABEL: Record<EditField, string> = {
  time: "время",
  duration: "продолжительность",
  party: "число гостей",
  tables: "стол",
  wants: "пожелания к столу",
};

/** Правка в работе: время может быть ещё не выбрано. */
export type EditDraft = Omit<EditValue, "startMin"> & { startMin: number | null };

/**
 * «Изменить» после чужой правки брони: перенести правку на живую бронь. Поля,
 * которые хостес уже поменяла (отличаются от `base` — брони на момент
 * «Изменить»), остаются её; остальные берутся из живой брони. Для подсказки:
 * `taken` — изменённое с другого устройства и взятое из живой брони, `kept` —
 * изменённое и там, и хостес: оставлено её значение.
 * Сохраняется потом с ревизией живой брони и `updateInput(live, value)`.
 */
export function rebaseEdit(
  base: EditValue, draft: EditDraft, live: EditValue,
): { value: EditDraft; taken: EditField[]; kept: EditField[] } {
  const timeOf = (v: EditDraft) => `${v.date}|${v.startMin}`;
  const wantsOf = (v: EditDraft) => `${v.console}|${v.vip}`;
  const mine: Record<EditField, boolean> = {
    time: timeOf(draft) !== timeOf(base),
    duration: draft.durationMin !== base.durationMin,
    party: draft.partySize !== base.partySize,
    tables: !sameSet(draft.tableIds, base.tableIds),
    wants: wantsOf(draft) !== wantsOf(base),
  };
  const theirs: Record<EditField, boolean> = {
    time: timeOf(live) !== timeOf(base),
    duration: live.durationMin !== base.durationMin,
    party: live.partySize !== base.partySize,
    tables: !sameSet(live.tableIds, base.tableIds),
    wants: wantsOf(live) !== wantsOf(base),
  };
  const value: EditDraft = {
    date: mine.time ? draft.date : live.date,
    startMin: mine.time ? draft.startMin : live.startMin,
    durationMin: mine.duration ? draft.durationMin : live.durationMin,
    partySize: mine.party ? draft.partySize : live.partySize,
    tableIds: mine.tables ? draft.tableIds : live.tableIds,
    console: mine.wants ? draft.console : live.console,
    vip: mine.wants ? draft.vip : live.vip,
  };
  const fields = Object.keys(mine) as EditField[];
  // Оба поменяли поле на одно и то же значение — согласие, не конфликт: подсказки не нужно.
  const same: Record<EditField, boolean> = {
    time: timeOf(draft) === timeOf(live),
    duration: draft.durationMin === live.durationMin,
    party: draft.partySize === live.partySize,
    tables: sameSet(draft.tableIds, live.tableIds),
    wants: wantsOf(draft) === wantsOf(live),
  };
  return {
    value,
    taken: fields.filter((f) => theirs[f] && !mine[f]),
    kept: fields.filter((f) => theirs[f] && mine[f] && !same[f]),
  };
}
