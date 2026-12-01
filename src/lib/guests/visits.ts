/**
 * Визиты гостя — его резервы и посадки без резерва во всех заведениях сети
 * (`crm_guest_visits`). Страница гостя показывает их во вкладке «Визиты», а
 * сводные цифры — в панели «Сводка». Здесь только разбор ответа и подсчёт,
 * без React: проверяется `visits.test.mts`.
 */

export type GuestVisitState = "booked" | "seated" | "finished" | "cancelled" | "no_show";

export type GuestVisit = {
  id: string;
  venueId: string;
  venueName: string;
  /** Рабочая дата заведения, YYYY-MM-DD (резерв на 01:00 — ещё вечер прошлого дня). */
  businessDate: string;
  startsAt: string;
  /** Время начала по часам заведения, ЧЧ:ММ. */
  time: string;
  durationMin: number;
  partySize: number;
  state: GuestVisitState;
  confirmed: boolean;
  lateMin: number | null;
  channel: string;
  wishes: string | null;
  wants: { console?: "ps4" | "ps5"; vip?: boolean };
  hookah: { prepare: boolean; mix: string | null } | null;
  /** Итоговый депозит VIP, ₽; null — без депозита. */
  deposit: number | null;
  /** Столы резерва (названия), сейчас занятые или последние. */
  tables: string[];
};

export type GuestVisits = {
  /** false — у пользователя нет права смотреть «Зал»: визитов не видно. */
  canView: boolean;
  visits: GuestVisit[];
  /** Рабочий день активного заведения, YYYY-MM-DD. */
  today: string | null;
};

const STATES: GuestVisitState[] = ["booked", "seated", "finished", "cancelled", "no_show"];
/** С какого опоздания визит считается «с опозданием» — как жёлтый статус «Зала». */
export const LATE_VISIT_MIN = 5;

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v));

export function parseGuestVisits(raw: unknown): GuestVisits {
  const o = (raw ?? {}) as Record<string, unknown>;
  const list = Array.isArray(o.visits) ? o.visits : [];
  return {
    canView: o.canView === true,
    today: typeof o.today === "string" ? o.today : null,
    visits: list.map((x) => {
      const v = (x ?? {}) as Record<string, unknown>;
      const wants = (v.wants ?? {}) as Record<string, unknown>;
      const hookah = v.hookah as Record<string, unknown> | null;
      const state = STATES.includes(v.state as GuestVisitState) ? (v.state as GuestVisitState) : "finished";
      const deposit = v.deposit == null ? null : num(v.deposit);
      return {
        id: str(v.id),
        venueId: str(v.venueId),
        venueName: str(v.venueName),
        businessDate: str(v.businessDate),
        startsAt: str(v.startsAt),
        time: str(v.time),
        durationMin: num(v.durationMin) || 0,
        partySize: num(v.partySize) || 1,
        state,
        confirmed: v.confirmed !== false,
        lateMin: v.lateMin == null ? null : num(v.lateMin),
        channel: str(v.channel),
        wishes: typeof v.wishes === "string" && v.wishes.trim() ? v.wishes.trim() : null,
        wants: {
          ...(wants.console === "ps4" || wants.console === "ps5" ? { console: wants.console } : {}),
          ...(wants.vip === true ? { vip: true } : {}),
        },
        hookah:
          hookah && typeof hookah === "object"
            ? {
                prepare: hookah.prepare === true,
                mix: typeof hookah.mix === "string" && hookah.mix.trim() ? hookah.mix.trim() : null,
              }
            : null,
        deposit: deposit != null && Number.isFinite(deposit) && deposit > 0 ? deposit : null,
        tables: Array.isArray(v.tables) ? v.tables.map(str).filter(Boolean) : [],
      };
    }),
  };
}

/** Гость пришёл: сидит сейчас или уже ушёл. */
export const visitHappened = (v: GuestVisit) => v.state === "seated" || v.state === "finished";

export type VisitFilter = "all" | "came" | "upcoming" | "no_show" | "cancelled";

/** Резерв ещё ждём: «ждём» на сегодня или позже. Прошедший «ждём» — не будущий. */
export const visitUpcoming = (v: GuestVisit, today: string | null) =>
  v.state === "booked" && (!today || v.businessDate >= today);

export function filterVisits(visits: GuestVisit[], filter: VisitFilter, today: string | null): GuestVisit[] {
  switch (filter) {
    case "came":
      return visits.filter(visitHappened);
    case "upcoming":
      return visits.filter((v) => visitUpcoming(v, today));
    case "no_show":
      return visits.filter((v) => v.state === "no_show");
    case "cancelled":
      return visits.filter((v) => v.state === "cancelled");
    default:
      return visits;
  }
}

export type GuestVisitSummary = {
  /** Сколько раз гость пришёл. */
  came: number;
  /** Резервы, которые ещё ждём. */
  upcoming: number;
  noShows: number;
  cancelled: number;
  /** Визиты с опозданием от `LATE_VISIT_MIN` минут. */
  late: number;
  /** Сколько гостей в среднем за столом, одна цифра после запятой; null — визитов нет. */
  avgParty: number | null;
  firstVisit: GuestVisit | null;
  lastVisit: GuestVisit | null;
  /** Ближайший резерв, который ещё ждём (сегодня и позже). */
  next: GuestVisit | null;
  /** Столы, за которыми гость сидел чаще всего: до трёх. */
  favoriteTables: { name: string; count: number }[];
  /** Кальян из резервов: миксы, свежие первыми, без повторов. */
  hookahMixes: string[];
  /** Пожелания к столу из резервов. */
  wantsConsole: "ps4" | "ps5" | null;
  wantsVip: boolean;
  /** Последние пожелания из резервов (до трёх, без повторов). */
  wishes: string[];
  /** Больше одного заведения — в списке нужна колонка «Заведение». */
  multiVenue: boolean;
};

/** `visits` — свежие первыми, как отдаёт база. `today` — рабочий день заведения. */
export function summarizeVisits(visits: GuestVisit[], today: string | null): GuestVisitSummary {
  const came = visits.filter(visitHappened);
  const upcoming = visits
    .filter((v) => visitUpcoming(v, today))
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const tableCounts = new Map<string, number>();
  for (const v of came) for (const t of new Set(v.tables)) tableCounts.set(t, (tableCounts.get(t) ?? 0) + 1);
  const favoriteTables = [...tableCounts]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "ru", { numeric: true }))
    .slice(0, 3);
  const unique = (xs: (string | null | undefined)[], limit: number) => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const x of xs) {
      const key = x?.trim().toLowerCase();
      if (!x || !key || seen.has(key)) continue;
      seen.add(key);
      out.push(x.trim());
      if (out.length === limit) break;
    }
    return out;
  };
  const consoles = visits.map((v) => v.wants.console).filter(Boolean) as ("ps4" | "ps5")[];
  const partyTotal = came.reduce((s, v) => s + v.partySize, 0);
  return {
    came: came.length,
    upcoming: upcoming.length,
    noShows: visits.filter((v) => v.state === "no_show").length,
    cancelled: visits.filter((v) => v.state === "cancelled").length,
    late: came.filter((v) => (v.lateMin ?? 0) >= LATE_VISIT_MIN).length,
    avgParty: came.length ? Math.round((partyTotal / came.length) * 10) / 10 : null,
    firstVisit: came.length ? came[came.length - 1] : null,
    lastVisit: came[0] ?? null,
    next: upcoming[0] ?? null,
    favoriteTables,
    hookahMixes: unique(visits.map((v) => v.hookah?.mix), 6),
    wantsConsole: consoles[0] ?? null,
    wantsVip: visits.some((v) => v.wants.vip),
    wishes: unique(visits.map((v) => v.wishes), 3),
    multiVenue: new Set(visits.map((v) => v.venueId)).size > 1,
  };
}

/** Группы списка визитов по месяцам: «Ноябрь 2026», свежие первыми. */
export function groupVisitsByMonth(visits: GuestVisit[]): { key: string; title: string; visits: GuestVisit[] }[] {
  const groups: { key: string; title: string; visits: GuestVisit[] }[] = [];
  for (const v of visits) {
    const key = v.businessDate.slice(0, 7);
    let g = groups[groups.length - 1];
    if (!g || g.key !== key) {
      const [y, m] = key.split("-").map(Number);
      const month = new Date(Date.UTC(y, (m || 1) - 1, 1)).toLocaleString("ru-RU", {
        month: "long",
        timeZone: "UTC",
      });
      g = { key, title: `${month.charAt(0).toUpperCase()}${month.slice(1)} ${y}`, visits: [] };
      groups.push(g);
    }
    g.visits.push(v);
  }
  return groups;
}

/**
 * «Последний» в сводке страницы гостя — то же правило, что «Последний визит» в списке гостей
 * и в «Резервах»: самая поздняя из дат — визит по резерву (сегодняшний тоже), чек Quick
 * Resto, «Последний визит» из Notion. `pastVisit` — прошлый визит по этому правилу (раньше
 * сегодняшнего рабочего дня, `GuestDetail.lastVisit`), резервы добавляют сегодняшний.
 * Даты — `YYYY-MM-DD`; null — визитов нет.
 */
export function latestVisitDate(pastVisit: string | null | undefined, summary: Pick<GuestVisitSummary, "lastVisit"> | null): string | null {
  const own = summary?.lastVisit?.businessDate ?? null;
  const past = pastVisit ?? null;
  if (!own || !past) return own ?? past;
  return own > past ? own : past;
}
