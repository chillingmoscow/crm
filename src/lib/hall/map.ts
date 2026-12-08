import { countRu } from "../format/plural.ts";
import type { EventTerms } from "./event.ts";
import type { HookahState } from "./hookah.ts";
import type { HallOpenOrder } from "./open-orders.ts";
import { guestStatus, type GuestStatus } from "../guests/status.ts";
import type { PassMark } from "./pass.ts";
import { toDayMinutes } from "./time.ts";
import type { Channel, HallReservation, HallTable, ReservationState } from "./types.ts";

/** Группа анкеты гостя для «Что важно знать»: характер, увлечения, напитки, перемещения. */
export type GuestPrefKind = "personality" | "hobbies" | "alcohol" | "mobility";
export type GuestPref = { kind: GuestPrefKind; values: string[] };
const PREF_KINDS: readonly GuestPrefKind[] = ["personality", "hobbies", "alcohol", "mobility"];

export type HallGuest = {
  id: string;
  name: string;
  phone: string | null;
  flags: { regular: boolean; faceId: boolean; birthdayToday: boolean; oftenLate: boolean };
  /**
   * Резервы гостя по аккаунту. `isNew` — «новый гость»: ни наших визитов, ни чеков Quick Resto,
   * ни визита в Notion (миграция 475); `visits` — только наши визиты. `status` — статус гостя
   * в активном заведении (миграция 481); null — визитов нет или ещё не посчитан. `brief` —
   * выжимка портрета гостя в активном заведении (миграция 489) для подсказки «Обычно: …»;
   * null — портрета нет или ещё не посчитан.
   */
  stats: {
    visits: number; late: number; avgLate: number; noshow: number; cancel: number; isNew: boolean;
    status: GuestStatus | null; brief: GuestBrief | null;
  };
  /** Группа Quick Resto этого заведения и её скидка, %. */
  group: string | null;
  discount: number | null;
  /** Заметка команды (с правом на подробности). */
  note: string | null;
  /** Анкета по группам, пустые группы опущены (с правом на подробности). */
  prefs: GuestPref[];
  /** Номера машин гостя (с правом на подробности). */
  cars: string[];
  /** Любимые столы заведения по чекам и резервам (498): от двух визитов, до трёх, чаще — первыми. */
  favTableIds: string[];
  /** Фото гостя (постоянный адрес `/api/media`); только с правом на базу гостей (`withGuestExtras`). */
  photoUrl: string | null;
  /** Последний визит раньше дня на экране — резерв, чек Quick Resto или Notion (475), рабочая дата YYYY-MM-DD (`withGuestExtras`). */
  lastVisit: string | null;
  /** «обычно пт–сб, 21:00–23:00» по резервам за полгода (`withGuestExtras`). */
  usualTime: string | null;
  /** Знакомые гостя — id гостей (`withGuestExtras`): к кому можно подсадить. */
  friendIds: string[];
};

/**
 * Выжимка портрета гостя (`crm_guest_portrait_brief`, миграция 489): до трёх позиций, которые
 * гость обычно заказывает, и до трёх любимых категорий. Стол из выжимки экран не берёт:
 * любимые столы — только `favTableIds` (498).
 */
export type GuestBrief = { items: string[]; loves: string[] };

export { firstName } from "./guest-name.ts";
export type GuestHit = HallGuest & {
  /** Телефон записан (сам номер — только с правом на подробности). */
  hasPhone: boolean;
  /** Когда гость ознакомлен с правилами заведения; null — ещё нет. */
  rulesAckAt: string | null;
};
export type Deposit = { calculated: number; final: number; reason: string | null; changedBy: string | null };
/** «Кальян к приходу»; `handed` — мастер отметил «Передал(а)» к нынешнему началу резерва (486). */
export type Hookah = HookahState;

export type HallDayReservation = HallReservation & {
  guest: HallGuest | null;
  /** Кто сидит вместе с главным гостем (`guest`), в порядке добавления (миграция 514). */
  companions: { id: string; name: string }[];
  wishes: string | null;
  cars: string[];
  deposit: Deposit | null;
  /** «Условия» мероприятия (резерв на 2+ стола); null — не заполнялись. */
  eventTerms: EventTerms | null;
  hookah: Hookah | null;
  rulesAck: boolean;
  /** В резерве записан автомобиль — нужен пропуск (и без права видеть сами номера). */
  needsPass: boolean;
  /** «Пропуск заказан»: когда и кто; null — не заказан. */
  pass: PassMark | null;
  /** Пожелания к столу: приставка и VIP. */
  wants: { console: "ps4" | "ps5" | null; vip: boolean };
};

export type HallDay = {
  /** Заведение, чей это день: экран сверяет его со своим (сменили заведение в другой вкладке). */
  venueId: string;
  now: string;
  businessDate: string;
  timezone: string;
  dayStartHour: number;
  nowMin: number;
  /** Залы по порядку (`sortOrder`). */
  halls: { id: string; name: string; sortOrder: number }[];
  tables: HallTable[];
  reservations: HallDayReservation[];
  /**
   * Сегодня: гости прошлых дней, которые по базе ещё сидят (`crm_hall_open_seats`,
   * любой давности), с `carriedFrom`. Не брони дня — в счётчики дня не входят, но
   * их столы заняты до «сейчас» (`stints`). Другой день — пусто.
   */
  carryOver: HallDayReservation[];
  canManage: boolean;
  canCancel: boolean;
  canSeeDetails: boolean;
  /**
   * Брони, оставшиеся незакрытыми в прошлых рабочих днях (до 7 дней назад):
   * «ждём» — с правом отмены, «сидят» — с правом менять брони. Только у
   * сегодняшнего дня; `firstDate` — самый ранний такой день. null — нет.
   */
  unclosed: { count: number; firstDate: string } | null;
  /**
   * Открытые заказы Quick Resto на столах (миграция 486): только у сегодняшнего дня. По столу
   * — `tableOrders`.
   */
  openOrders: HallOpenOrder[];
  /** С какого момента опрос кассы не удаётся (null — касса отвечает); подпись — `ordersDownText`. */
  ordersDownSince: string | null;
};

type Obj = Record<string, unknown>;

const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});
const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** Анкета из ответа зала: `[{kind, values}]`; неизвестные группы и пустые значения отбрасываются. */
function mapPrefs(v: unknown): GuestPref[] {
  if (!Array.isArray(v)) return [];
  const out: GuestPref[] = [];
  for (const item of v) {
    const p = obj(item);
    const kind = PREF_KINDS.find((k) => k === p.kind);
    const values = strs(p.values).map((x) => x.trim()).filter(Boolean);
    if (kind && values.length) out.push({ kind, values });
  }
  return out;
}

/** Визитов, после которых опоздания уже о чём-то говорят: одно опоздание из одного визита — ещё не привычка. */
export const OFTEN_LATE_MIN_VISITS = 3;

/** «Часто опаздывает»: не меньше 3 визитов и опоздания в 30 % из них. */
export function isOftenLate(visits: number, late: number): boolean {
  return visits >= OFTEN_LATE_MIN_VISITS && late / visits >= 0.3;
}

/**
 * Подпись о визитах гостя в поиске и «Списке»: «3 визита» — по нашим резервам; «новый
 * гость» — нигде не бывал (ни резервов, ни чеков Quick Resto, ни визита в Notion); «бывал
 * у нас» — резервов нет, но есть чек Quick Resto или визит из Notion.
 */
export function guestVisitsText(stats: Pick<HallGuest["stats"], "visits" | "isNew">): string {
  if (stats.visits > 0) return countRu(stats.visits, "визит", "визита", "визитов");
  return stats.isNew ? "новый гость" : "бывал у нас";
}

const briefNames = (v: unknown): string[] =>
  strs(v).map((x) => x.trim()).filter(Boolean).slice(0, 3);

/** Выжимка портрета из статистики гостя; пустая (ни позиций, ни категорий) — null. */
export function mapBrief(raw: unknown): GuestBrief | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const b = obj(raw);
  const items = briefNames(b.items);
  const loves = briefNames(b.loves);
  if (!items.length && !loves.length) return null;
  return { items, loves };
}

/**
 * Подсказка о госте в «Резервах», по строке на факт: «Любимые столы 3, V1» (`favCodes` — из
 * `favTableIds`, одно правило с шагом «Стол», миграция 498) и «Обычно: …» из выжимки портрета.
 * Нечего сказать — пустой список.
 */
export function guestBriefLines(brief: GuestBrief | null | undefined, favCodes: readonly string[] = []): string[] {
  return [
    favCodes.length ? `${favCodes.length > 1 ? "Любимые столы" : "Любимый стол"} ${favCodes.join(", ")}` : null,
    brief?.items.length ? `Обычно: ${brief.items.join(", ")}` : null,
  ].filter((x): x is string => !!x);
}

/**
 * Статус гостя, который стоит показать бейджем в «Резервах»: «Активный» и «Разовый» — нет
 * (ничего не подсказывают у стола). Рядом с подписью о визитах (`withVisitsText`: поиск
 * гостя, окно посадки) «Новый» тоже не показываем — там уже есть «новый гость» / «1 визит».
 */
export function hallGuestStatus(
  stats: Pick<HallGuest["stats"], "status">,
  withVisitsText = false,
): GuestStatus | null {
  const s = stats.status;
  if (!s || s === "active" || s === "one_time" || (withVisitsText && s === "new")) return null;
  return s;
}

/**
 * Занятость столов дня: брони дня и гости прошлых дней, которые по базе ещё сидят
 * (`carryOver`, есть только у сегодняшнего дня). Единственный вход для всего, что
 * решает «свободен ли стол» (карточка, подбор, «Разместить», шаг «Стол» новой брони
 * и «Изменить», пересадка, таймлайн), — чтобы никто не забыл `carryOver`.
 */
export function dayOccupancy(day: Pick<HallDay, "reservations"> & { carryOver?: HallDayReservation[] }): HallDayReservation[] {
  return day.carryOver?.length ? [...day.reservations, ...day.carryOver] : day.reservations;
}

/** Гость в ответе зала и поиска; телефон и заметки скрыты, если нет права на детали. */
export function mapGuest(raw: unknown, canSeeDetails: boolean): HallGuest | null {
  if (!raw || typeof raw !== "object") return null;
  const g = obj(raw);
  const flags = obj(g.flags);
  const st = obj(g.stats);
  const stats = {
    visits: num(st.visits), late: num(st.late), avgLate: num(st.avgLate),
    noshow: num(st.noshow), cancel: num(st.cancel),
    // До 475 признака не было — тогда «новый» значило «нет наших визитов».
    isNew: typeof st.isNew === "boolean" ? st.isNew : num(st.visits) === 0,
    status: guestStatus(st.status),
    brief: mapBrief(st.brief),
  };
  return {
    id: String(g.id),
    name: str(g.name) ?? "без имени",
    phone: canSeeDetails ? str(g.phone) : null,
    flags: {
      regular: flags.regular === true,
      // Face ID — подробность гостя, как в карточке гостя: без права метки нет.
      faceId: canSeeDetails && flags.faceId === true,
      birthdayToday: flags.birthdayToday === true,
      oftenLate: isOftenLate(stats.visits, stats.late),
    },
    stats,
    group: str(g.group),
    discount: typeof g.discount === "number" ? g.discount : null,
    note: canSeeDetails ? str(g.note) : null,
    prefs: canSeeDetails ? mapPrefs(g.prefs) : [],
    cars: canSeeDetails ? strs(g.cars) : [],
    favTableIds: strs(g.favTables),
    photoUrl: null,
    lastVisit: null,
    usualTime: null,
    friendIds: [],
  };
}

/** Фото и прошлый визит гостя (`crm_guest_visit_extras`), по id гостя. */
export type GuestExtras = ReadonlyMap<string, Pick<HallGuest, "photoUrl" | "lastVisit" | "usualTime" | "friendIds">>;

/** Гости дня (брони и гости прошлых дней) — для одного запроса `crm_guest_visit_extras`. */
export function dayGuestIds(day: Pick<HallDay, "reservations" | "carryOver">): string[] {
  const ids = new Set<string>();
  for (const r of [...day.reservations, ...day.carryOver]) if (r.guest) ids.add(r.guest.id);
  return [...ids];
}

/** День с фото и прошлым визитом гостей; гостя нет в `extras` — без них. */
export function withGuestExtras(day: HallDay, extras: GuestExtras): HallDay {
  if (extras.size === 0) return day;
  const add = (r: HallDayReservation): HallDayReservation => {
    const e = r.guest ? extras.get(r.guest.id) : undefined;
    return e && r.guest ? { ...r, guest: { ...r.guest, ...e } } : r;
  };
  return { ...day, reservations: day.reservations.map(add), carryOver: day.carryOver.map(add) };
}

/** Фоновая копия дня читается без фото и прошлых визитов — берём их из прежней копии. */
export function keepGuestExtras(prev: HallDay | undefined, next: HallDay): HallDay {
  if (!prev) return next;
  const extras = new Map<string, GuestExtras extends ReadonlyMap<string, infer V> ? V : never>();
  for (const { guest } of [...prev.reservations, ...prev.carryOver]) {
    if (guest) extras.set(guest.id, { photoUrl: guest.photoUrl, lastVisit: guest.lastVisit, usualTime: guest.usualTime, friendIds: guest.friendIds });
  }
  return withGuestExtras(next, extras);
}

export function mapGuestHit(raw: unknown, canSeeDetails: boolean): GuestHit | null {
  const base = mapGuest(raw, canSeeDetails);
  if (!base) return null;
  const g = obj(raw);
  return {
    ...base,
    hasPhone: g.hasPhone === true || base.phone !== null,
    rulesAckAt: str(g.rulesAckAt),
  };
}

function mapPass(raw: unknown): PassMark | null {
  const p = obj(raw);
  return typeof p.orderedAt === "string" ? { orderedAt: p.orderedAt, by: typeof p.by === "string" ? p.by : "" } : null;
}

function mapDeposit(raw: unknown): Deposit | null {
  if (!raw || typeof raw !== "object") return null;
  const d = obj(raw);
  return {
    calculated: num(d.calculated), final: num(d.final),
    reason: str(d.reason), changedBy: str(d.changedBy),
  };
}

function mapEventTerms(raw: unknown): EventTerms | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const t = obj(raw);
  const money = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    deposit: money(t.deposit), prepayment: money(t.prepayment), note: str(t.note),
    changedBy: str(t.changedBy), changedAt: str(t.changedAt),
  };
}

function mapHookah(raw: unknown): Hookah | null {
  if (!raw || typeof raw !== "object") return null;
  const h = obj(raw);
  return { prepare: h.prepare === true, mix: str(h.mix), handed: h.handed === true };
}

function mapUnclosed(raw: unknown): HallDay["unclosed"] {
  const u = obj(raw);
  const count = num(u.count);
  const firstDate = str(u.firstDate);
  return count > 0 && firstDate && /^\d{4}-\d{2}-\d{2}$/.test(firstDate) ? { count, firstDate } : null;
}

/**
 * Тот же день с точки зрения экрана: всё, кроме «сейчас» (`now`, `nowMin` меняются на
 * каждом чтении). Гости прошлых дней, «не закрыто», пояс и начало дня входят: стол
 * вчерашних гостей, закрытый с другого устройства, должен освободиться без перезагрузки.
 */
export function sameHallDay(a: HallDay, b: HallDay): boolean {
  const pick = (d: HallDay) => JSON.stringify({ ...d, now: null, nowMin: null });
  return pick(a) === pick(b);
}

/** Ответ `crm_hall_day` → типы экрана «Зал»; время переводится в минуты рабочего дня. */
export function mapHallDay(raw: unknown): HallDay {
  const r = obj(raw);
  if (typeof r.businessDate !== "string" || typeof r.timezone !== "string" || typeof r.now !== "string") {
    throw new Error("Не удалось загрузить зал: неполный ответ сервера");
  }
  const { businessDate, timezone, now } = r;
  const canSeeDetails = r.canSeeDetails === true;
  const min = (iso: unknown): number | null =>
    typeof iso === "string" ? toDayMinutes(iso, businessDate, timezone) : null;

  const tables: HallTable[] = (Array.isArray(r.tables) ? r.tables : []).map((x) => {
    const t = obj(x);
    return {
      id: String(t.id), hallId: String(t.hallId), code: String(t.code), name: String(t.name),
      maxGuests: num(t.maxGuests, 1),
      comfortGuests: Math.min(num(t.comfortGuests, num(t.maxGuests, 1)), num(t.maxGuests, 1)),
      seatingNote: typeof t.seatingNote === "string" && t.seatingNote.trim() ? t.seatingNote.trim() : null,
      description: typeof t.description === "string" && t.description.trim() ? t.description.trim() : null,
      console: t.console === "ps4" || t.console === "ps5" ? t.console : null,
      isVip: t.isVip === true,
      vipHourPrice: typeof t.vipHourPrice === "number" ? t.vipHourPrice : null,
      sortOrder: num(t.sortOrder),
      closedToday: t.closedToday === true,
      closedReason: t.closedToday === true && typeof t.closedReason === "string" && t.closedReason.trim() ? t.closedReason.trim() : null,
      archived: t.archived === true,
    };
  });

  const mapCash = (x: unknown): Pick<HallDayReservation, "cash"> => {
    const c = obj(x);
    return c.kind === "walk_in" || c.kind === "arrival"
      ? { cash: { kind: c.kind, untouched: c.untouched === true, guestsUnknown: c.guestsUnknown === true } }
      : {};
  };

  const mapReservation = (x: unknown): HallDayReservation => {
    const v = obj(x);
    const guest = mapGuest(v.guest, canSeeDetails);
    const rawGuest = obj(v.guest);
    return {
      id: String(v.id),
      revision: num(v.revision, 1),
      tableIds: strs(v.tableIds),
      guestId: str(v.guestId),
      startMin: min(v.startsAt) ?? 0,
      durationMin: num(v.durationMin),
      partySize: num(v.partySize, 1),
      state: String(v.state) as ReservationState,
      confirmed: v.confirmed === true,
      arrivedMin: min(v.arrivedAt),
      finishedMin: min(v.finishedAt),
      ...(v.autoFinished === true ? { autoFinished: true } : {}),
      ...(v.cashResolved === true ? { cashResolved: true } : {}),
      ...mapCash(v.cash),
      channel: String(v.channel) as Channel,
      // Занятость столов как в базе: проверки столов на клиенте идут по ней (`busySpans`).
      stints: Array.isArray(v.stints)
        ? v.stints.flatMap((raw) => {
          const st = obj(raw);
          const from = min(st.from);
          const to = min(st.to);
          return typeof st.tableId === "string" && from !== null && to !== null
            ? [{ tableId: st.tableId, fromMin: from, toMin: to, current: st.current === true, overstay: st.overstay === true }]
            : [];
        })
        : undefined,
      tableSinceMin: v.tableSince && typeof v.tableSince === "object" && !Array.isArray(v.tableSince)
        ? Object.fromEntries(Object.entries(v.tableSince as Record<string, unknown>).map(([id, at]) => [id, min(at)]))
        : undefined,
      guest,
      companions: (Array.isArray(v.companions) ? v.companions : []).flatMap((x) => {
        const c = obj(x);
        return typeof c.id === "string" ? [{ id: c.id, name: str(c.name) ?? "без имени" }] : [];
      }),
      wishes: str(v.wishes),
      cars: strs(v.cars),
      deposit: mapDeposit(v.deposit),
      eventTerms: mapEventTerms(v.eventTerms),
      hookah: mapHookah(v.hookah),
      rulesAck: v.rulesAck === true || obj(rawGuest.flags).rulesAck === true,
      needsPass: v.needsPass === true,
      pass: mapPass(v.pass),
      wants: {
        console: obj(v.wants).console === "ps4" || obj(v.wants).console === "ps5" ? (obj(v.wants).console as "ps4" | "ps5") : null,
        vip: obj(v.wants).vip === true,
      },
      ...(typeof v.businessDate === "string" ? { carriedFrom: v.businessDate } : {}),
    };
  };
  const reservations = (Array.isArray(r.reservations) ? r.reservations : []).map(mapReservation);
  const openOrders: HallOpenOrder[] = (Array.isArray(r.openOrders) ? r.openOrders : []).flatMap((x) => {
    const o = obj(x);
    const openedMin = min(o.openedAt);
    return typeof o.tableId === "string" && typeof o.openedAt === "string" && openedMin !== null
      ? [{ tableId: o.tableId, orderId: num(o.orderId), openedAt: o.openedAt, openedMin, total: num(o.total), guests: num(o.guests), waiter: str(o.waiter), reservationId: str(o.reservationId) }]
      : [];
  });
  const carryOver = (Array.isArray(r.carryOver) ? r.carryOver : []).map(mapReservation);

  return {
    venueId: String(r.venueId ?? ""),
    now, businessDate, timezone,
    dayStartHour: num(r.dayStartHour),
    nowMin: toDayMinutes(now, businessDate, timezone),
    halls: (Array.isArray(r.halls) ? r.halls : []).map((h) => ({ id: String(obj(h).id), name: String(obj(h).name), sortOrder: num(obj(h).sortOrder) })),
    tables, reservations, carryOver,
    canManage: r.canManage === true,
    canCancel: r.canCancel === true,
    canSeeDetails,
    unclosed: mapUnclosed(r.unclosed),
    openOrders,
    ordersDownSince: str(r.ordersDownSince),
  };
}
