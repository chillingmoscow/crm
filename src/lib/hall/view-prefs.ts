// Вид «Резервов», который пользователь выбрал в этом браузере: какие залы
// показывать и сколько столов ставить в ряд.
//
// Хранится в cookie (как выбор «Обзора», `src/lib/ui/overview-pref.ts`):
// страницу рисует сервер, и с cookie она сразу приходит в нужном виде —
// скрытый зал не мелькает до загрузки скриптов, карточки не перестраиваются.

/**
 * Сколько столов в ряд можно выбрать; null — «Авто». Шести нет: карточка уже
 * ~300px не вмещает гостя и время. Выбранное число — потолок: на узком экране
 * карточки не сжимаются уже `HALL_CARD_MIN_PX` (кроме двух в ряд на планшете), ряд
 * становится короче.
 */
export const HALL_COLUMN_OPTIONS = [3, 4, 5] as const;
/** Самая узкая карточка, в которую помещается всё: аватар, имя, время, статус. */
export const HALL_CARD_MIN_PX = 300;
/** «Авто»: комфортная ширина карточки — столько, сколько влезает по ~340px. */
export const HALL_CARD_AUTO_PX = 340;
/**
 * Планшет вертикально: рядом с открытым меню остаётся ~460–530px, и по 300px вставал один
 * стол в ряд. Там карточки сжимаются до половины ряда, но не уже этого; телефону
 * (до ~430px) двух таких не хватает — он остаётся при одном столе в ряд.
 */
export const HALL_CARD_TIGHT_PX = 212;
/** Зазор между карточками (`gap-x-4`). */
export const HALL_CARD_GAP_PX = 16;

/** Сколько карточек помещается в ряд шириной `width` (та же раскладка, что у `hallGridColumns`). */
export function hallColumnsFit(width: number): number {
  const by = (min: number) => Math.max(1, Math.floor((width + HALL_CARD_GAP_PX) / (min + HALL_CARD_GAP_PX)));
  return Math.max(by(HALL_CARD_MIN_PX), Math.min(2, by(HALL_CARD_TIGHT_PX)));
}

/**
 * Столбцы сетки столов: «Авто» — сколько влезает карточек комфортной ширины; выбранное число —
 * потолок. Только CSS, без замеров: сервер сразу отдаёт нужную раскладку. `50% - 9px` — половина
 * ряда без зазора (и пиксель запаса на округление).
 */
export function hallGridColumns(columns: HallColumns): string {
  const min = (px: number) => `min(100%, clamp(${HALL_CARD_TIGHT_PX}px, 50% - 9px, ${px}px))`;
  if (!columns) return `repeat(auto-fill, minmax(${min(HALL_CARD_AUTO_PX)}, 1fr))`;
  return `repeat(auto-fill, minmax(max(${min(HALL_CARD_MIN_PX)}, calc((100% - ${columns - 1} * 1rem) / ${columns})), 1fr))`;
}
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

/**
 * «Список»: показывать ли завершённые и отменённые резервы — выбор сотрудника в этом
 * браузере. По умолчанию скрыты: список — про тех, кто ещё придёт или сидит.
 */
export const HALL_DONE_COOKIE = "sheerly_hall_done";
export const parseHallShowDone = (value: string | null | undefined) => value === "1";
