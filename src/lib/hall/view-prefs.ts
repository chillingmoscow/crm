// Вид «Резервов», который пользователь выбрал в этом браузере: какие залы
// показывать и сколько столов ставить в ряд.
//
// Хранится в cookie (как выбор «Обзора», `src/lib/ui/overview-pref.ts`):
// страницу рисует сервер, и с cookie она сразу приходит в нужном виде —
// скрытый зал не мелькает до загрузки скриптов, карточки не перестраиваются.

/**
 * Сколько столов в ряд можно выбрать; null — «Авто». Шести нет: карточка уже
 * ~300px не вмещает гостя и время. Выбранное число — потолок: на узком экране
 * карточки не сжимаются уже `HALL_CARD_MIN_PX`, ряд становится короче.
 */
export const HALL_COLUMN_OPTIONS = [3, 4, 5] as const;
/** Самая узкая карточка, в которую помещается всё: аватар, имя, время, статус. */
export const HALL_CARD_MIN_PX = 300;
/** «Авто»: комфортная ширина карточки — столько, сколько влезает по ~340px. */
export const HALL_CARD_AUTO_PX = 340;
export type HallColumns = (typeof HALL_COLUMN_OPTIONS)[number] | null;

export const HALL_COLUMNS_COOKIE = "sheerly_hall_columns";

/** Залы — у каждого заведения свои. */
export function hallHallsCookieName(venueId: string) {
  return `sheerly_hall_halls_${venueId.replace(/[^a-zA-Z0-9_]/g, "_")}`;
}

export function parseHallColumns(value: string | null | undefined): HallColumns {
  const n = Number(value);
  return (HALL_COLUMN_OPTIONS as readonly number[]).includes(n) ? (n as HallColumns) : null;
}

/** «id1,id2» → список залов; пусто — null (все залы). */
export function parseHallIds(value: string | null | undefined): string[] | null {
  const ids = (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return ids.length ? [...new Set(ids)] : null;
}

export const formatHallIds = (ids: string[] | null) => (ids && ids.length ? ids.join(",") : null);

/**
 * Выбор залов, сверенный с залами заведения: неизвестные отбрасываются;
 * ничего не осталось или выбраны все — null («Все залы»). Порядок — как у залов.
 */
export function normalizeHallIds(ids: string[] | null, halls: { id: string }[]): string[] | null {
  if (!ids) return null;
  const chosen = new Set(ids);
  const known = halls.filter((h) => chosen.has(h.id)).map((h) => h.id);
  if (known.length === 0 || known.length === halls.length) return null;
  return known;
}

/** Включить или выключить зал. Последний выбранный зал не снимается — пустой экран ни к чему. */
export function toggleHallId(ids: string[] | null, hallId: string, halls: { id: string }[]): string[] | null {
  const current = ids ?? halls.map((h) => h.id);
  if (current.includes(hallId)) {
    if (current.length === 1) return ids;
    return normalizeHallIds(current.filter((id) => id !== hallId), halls);
  }
  return normalizeHallIds([...current, hallId], halls);
}

/** Записать выбор в cookie на год (только в браузере); null — удалить. */
export function writePrefCookie(name: string, value: string | null) {
  document.cookie = value === null
    ? `${name}=; path=/; max-age=0; samesite=lax`
    : `${name}=${encodeURIComponent(value)}; path=/; max-age=31536000; samesite=lax`;
}

/**
 * Вид карточки стола — выбор сотрудника в этом браузере: «Классика» или
 * «Акцент» (занятый стол подкрашен цветом статуса, слева — полоса).
 */
export const HALL_CARD_VARIANTS = [
  { value: "classic", label: "Классика" },
  { value: "accent", label: "Акцент" },
] as const;
export type HallCardVariant = (typeof HALL_CARD_VARIANTS)[number]["value"];
export const HALL_CARD_COOKIE = "sheerly_hall_card";
export function parseHallCardVariant(value: string | null | undefined): HallCardVariant {
  return HALL_CARD_VARIANTS.find((v) => v.value === value)?.value ?? "classic";
}

/** «Неделя / Месяц»: какой период показывать — выбор сотрудника в этом браузере. */
export const HALL_CALENDAR_MODES = [
  { value: "week", label: "Неделя" },
  { value: "month", label: "Месяц" },
] as const;
export type HallCalendarMode = (typeof HALL_CALENDAR_MODES)[number]["value"];
export const HALL_CALENDAR_COOKIE = "sheerly_hall_calendar";
export function parseHallCalendarMode(value: string | null | undefined): HallCalendarMode {
  return HALL_CALENDAR_MODES.find((m) => m.value === value)?.value ?? "week";
}
