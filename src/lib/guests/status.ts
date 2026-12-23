import type { StatusTone } from "@/components/ui/status-badge";
import { formatDateCell } from "../format/date.ts";
import { pluralRu } from "../format/plural.ts";

/**
 * Статусы гостей (миграция 481): коды — те же, что отдаёт база и принимает фильтр списка,
 * в порядке «жизни» гостя — так они идут в фильтре и в справке.
 */
export const GUEST_STATUS_CODES = [
  "new",
  "not_returned",
  "one_time",
  "active",
  "slowing",
  "cooling",
  "lost",
  "returned",
] as const;
export type GuestStatus = (typeof GUEST_STATUS_CODES)[number];

/**
 * Подпись, тон бейджа и подсказка без порогов (пороги у заведения свои). «Пропал» — не
 * красный: красный значит «сделать сейчас», а таких гостей в базе большинство.
 */
export const GUEST_STATUSES: Record<GuestStatus, { label: string; tone: StatusTone; hint: string }> = {
  new: { label: "Новый", tone: "info", hint: "Был один раз, недавно" },
  not_returned: { label: "Не вернулся", tone: "warning", hint: "Был один раз и пока не вернулся" },
  one_time: { label: "Разовый", tone: "neutral", hint: "Был один раз, давно" },
  active: { label: "Активный", tone: "success", hint: "Ходит в своём обычном ритме" },
  slowing: { label: "Ходит реже", tone: "warning", hint: "Стал ходить заметно реже, чем раньше" },
  cooling: { label: "Остывает", tone: "warning", hint: "Не был дольше, чем обычно" },
  lost: { label: "Пропал", tone: "neutral", hint: "Не был намного дольше, чем обычно" },
  returned: { label: "Вернулся", tone: "accent", hint: "Пришёл после долгого перерыва" },
};

/** Код статуса из ответа базы; незнакомое значение — null (бейдж не показываем). */
export function guestStatus(value: unknown): GuestStatus | null {
  return typeof value === "string" && (GUEST_STATUS_CODES as readonly string[]).includes(value)
    ? (value as GuestStatus)
    : null;
}

/** Пороги статусов заведения: ключи, значения по умолчанию и границы — как в базе (`crm_guest_status_limits`). */
export type GuestStatusRules = {
  coolingFactor: number;
  coolingMinDays: number;
  lostFactor: number;
  lostMinDays: number;
  newDays: number;
  oneTimeDays: number;
  trendDays: number;
  trendRatio: number;
  trendMin: number;
  returnedDays: number;
  /** Сколько рабочих дней гость, с которым связались, стоит внизу вкладки статуса (500, 507). */
  contactSnoozeDays: number;
};
export type GuestStatusRuleKey = keyof GuestStatusRules;

export const GUEST_STATUS_RULE_LIMITS: Record<
  GuestStatusRuleKey,
  { def: number; min: number; max: number; whole: boolean }
> = {
  coolingFactor: { def: 2, min: 1, max: 10, whole: false },
  coolingMinDays: { def: 14, min: 1, max: 730, whole: true },
  lostFactor: { def: 4, min: 1, max: 10, whole: false },
  lostMinDays: { def: 90, min: 1, max: 730, whole: true },
  newDays: { def: 30, min: 1, max: 730, whole: true },
  oneTimeDays: { def: 180, min: 1, max: 730, whole: true },
  trendDays: { def: 90, min: 1, max: 730, whole: true },
  trendRatio: { def: 0.5, min: 0.1, max: 0.9, whole: false },
  trendMin: { def: 4, min: 1, max: 50, whole: true },
  returnedDays: { def: 30, min: 1, max: 730, whole: true },
  contactSnoozeDays: { def: 14, min: 1, max: 90, whole: true },
};
const RULE_KEYS = Object.keys(GUEST_STATUS_RULE_LIMITS) as GuestStatusRuleKey[];

export const defaultGuestStatusRules: GuestStatusRules = Object.fromEntries(
  RULE_KEYS.map((k) => [k, GUEST_STATUS_RULE_LIMITS[k].def]),
) as GuestStatusRules;

/** Значение порога в границах (целое — для дней и числа визитов). */
export function guestStatusRuleValid(key: GuestStatusRuleKey, value: number): boolean {
  const l = GUEST_STATUS_RULE_LIMITS[key];
  return Number.isFinite(value) && value >= l.min && value <= l.max && (!l.whole || Number.isInteger(value));
}

/**
 * Действующие пороги: отсутствующий ключ, не число или значение вне границ — значение по
 * умолчанию (так их читает база).
 */
export function fullGuestStatusRules(raw: Partial<Record<string, unknown>> | null | undefined): GuestStatusRules {
  const out = { ...defaultGuestStatusRules };
  for (const k of RULE_KEYS) {
    const v = raw?.[k];
    if (typeof v === "number" && guestStatusRuleValid(k, v)) out[k] = v;
  }
  return out;
}

/**
 * Несогласованные пороги — ошибка у второго поля пары (как проверяет база при сохранении,
 * «Проверьте пороги статусов гостей»): «Новый» короче «Разового», у «Остывает» дни и
 * множитель меньше, чем у «Пропал». Иначе «Не вернулся» или «Остывает» не наступают
 * никогда. Пустое поле (NaN) не сравнивается — у него своя ошибка.
 */
export function guestStatusRuleConflicts(r: GuestStatusRules): Partial<Record<GuestStatusRuleKey, string>> {
  const out: Partial<Record<GuestStatusRuleKey, string>> = {};
  if (r.newDays >= r.oneTimeDays) out.oneTimeDays = "Больше, чем у «Новый»";
  if (r.coolingMinDays >= r.lostMinDays) out.lostMinDays = "Больше, чем у «Остывает»";
  if (r.coolingFactor >= r.lostFactor) out.lostFactor = "Больше, чем у «Остывает»";
  return out;
}

/**
 * Пороги для сохранения: только отличающиеся от значений по умолчанию; все по умолчанию —
 * undefined (ключ `statuses` не нужен). Так в правилах не «застывают» значения по умолчанию.
 */
export function compactGuestStatusRules(rules: GuestStatusRules): Partial<GuestStatusRules> | undefined {
  const out: Partial<GuestStatusRules> = {};
  for (const k of RULE_KEYS) if (rules[k] !== defaultGuestStatusRules[k]) out[k] = rules[k];
  return Object.keys(out).length ? out : undefined;
}

const num = (v: number) => v.toLocaleString("ru-RU", { maximumFractionDigits: 2 });

/** Одна строка: что значит статус при этих порогах (настройки гостей, справка). */
export function guestStatusExplanation(status: GuestStatus, r: GuestStatusRules): string {
  switch (status) {
    case "new":
      return `Один визит, и с него прошло не больше ${num(r.newDays)} дн.`;
    case "not_returned":
      return `Один визит: прошло больше ${num(r.newDays)}, но не больше ${num(r.oneTimeDays)} дн.`;
    case "one_time":
      return `Один визит, и с него прошло больше ${num(r.oneTimeDays)} дн.`;
    case "active":
      return "Ходит в своём ритме — ни одно другое условие не подошло.";
    case "slowing":
      return `За последние ${num(r.trendDays)} дн. визитов не больше ${Math.round(r.trendRatio * 100)}% от предыдущих ${num(r.trendDays)} дн., где их было от ${num(r.trendMin)}.`;
    case "cooling":
      return `Не был дольше, чем ${num(r.coolingFactor)} × свой обычный перерыв, и не меньше ${num(r.coolingMinDays)} дн.`;
    case "lost":
      return `Не был дольше, чем ${num(r.lostFactor)} × свой обычный перерыв, и не меньше ${num(r.lostMinDays)} дн.`;
    case "returned":
      return `Пришёл после перерыва длиннее порога «Пропал»; статус держится ${num(r.returnedDays)} дн.`;
  }
}

const RULE_TEXT: Record<GuestStatusRuleKey, (r: GuestStatusRules) => string> = {
  newDays: (r) => `«Новый» — ${num(r.newDays)} дн.`,
  oneTimeDays: (r) => `«Разовый» — после ${num(r.oneTimeDays)} дн.`,
  coolingFactor: (r) => `«Остывает» — ${num(r.coolingFactor)} × перерыв`,
  coolingMinDays: (r) => `«Остывает» — не меньше ${num(r.coolingMinDays)} дн.`,
  lostFactor: (r) => `«Пропал» — ${num(r.lostFactor)} × перерыв`,
  lostMinDays: (r) => `«Пропал» — не меньше ${num(r.lostMinDays)} дн.`,
  returnedDays: (r) => `«Вернулся» — ${num(r.returnedDays)} дн.`,
  trendDays: (r) => `«Ходит реже» — период ${num(r.trendDays)} дн.`,
  trendRatio: (r) => `«Ходит реже» — ${Math.round(r.trendRatio * 100)}% визитов`,
  trendMin: (r) => `«Ходит реже» — от ${num(r.trendMin)} визитов`,
  contactSnoozeDays: (r) => `после контакта — внизу вкладки ${num(r.contactSnoozeDays)} дн.`,
};

/** Изменённые пороги для «Истории настроек»: «пороги статусов: «Новый» — 20 дн., …»; без изменений — "". */
export function describeGuestStatusRulesChange(
  before: Partial<Record<string, unknown>> | null | undefined,
  after: Partial<Record<string, unknown>> | null | undefined,
): string {
  const b = fullGuestStatusRules(before),
    a = fullGuestStatusRules(after);
  const changed = RULE_KEYS.filter((k) => b[k] !== a[k]).map((k) => RULE_TEXT[k](a));
  return changed.length ? `пороги статусов: ${changed.join(", ")}` : "";
}

/** «Обычно раз в N дней» по медиане перерывов; меньше дня или нет — null. */
export function guestIntervalText(intervalDays: number | null | undefined): string | null {
  if (intervalDays == null || !Number.isFinite(intervalDays)) return null;
  const n = Math.round(intervalDays);
  if (n < 1) return null;
  if (n === 1) return "Обычно каждый день";
  return `Обычно раз в ${n} ${pluralRu(n, "день", "дня", "дней")}`;
}

/** «Раз в 9 дней» — ячейка «Обычно» списка гостей; меньше дня или нет — null. */
export function guestIntervalShort(intervalDays: number | null | undefined): string | null {
  if (intervalDays == null || !Number.isFinite(intervalDays)) return null;
  const n = Math.round(intervalDays);
  if (n < 1) return null;
  if (n === 1) return "Каждый день";
  return `Раз в ${n} ${pluralRu(n, "день", "дня", "дней")}`;
}

/** «с 12 ноя» — дата смены статуса (рабочая дата `YYYY-MM-DD`); другой год — «с 12 ноя 2025». */
export function guestStatusSinceText(since: string | null | undefined, today?: string | null): string | null {
  if (!since || !/^\d{4}-\d{2}-\d{2}$/.test(since)) return null;
  const date = formatDateCell(since, undefined, { now: new Date(`${today ?? since}T12:00:00`) });
  return date && `с ${date}`;
}

/**
 * Вкладки страницы «Гости» (миграция 507): «Все», восемь статусов в порядке жизни гостя и
 * «Без визитов». Ключ — значение `?tab=` в адресе и ключ числа в `crm_guest_status_counts`.
 */
export const GUEST_TABS = [
  "all",
  "new",
  "active",
  "returned",
  "slowing",
  "cooling",
  "not_returned",
  "lost",
  "one_time",
  "none",
] as const;
export type GuestTab = (typeof GUEST_TABS)[number];

export const GUEST_TAB_LABELS: Record<GuestTab, string> = {
  all: "Все",
  new: "Новые",
  active: "Активные",
  returned: "Вернулись",
  slowing: "Ходят реже",
  cooling: "Остывают",
  not_returned: "Не вернулись",
  lost: "Пропали",
  one_time: "Разовые",
  none: "Без визитов",
};

/** Вкладка из адреса (`?tab=`); нет или незнакомое значение — «Все». */
export function guestTab(value: unknown): GuestTab {
  return typeof value === "string" && (GUEST_TABS as readonly string[]).includes(value)
    ? (value as GuestTab)
    : "all";
}

/**
 * Какие вкладки стоят в ряду, а какие — под «Ещё»: в ряду «Все», вкладки с гостями и те, что
 * открывали (`keep`: выбранная или открытая по ссылке), пустые — под «Ещё». Порядок — как у
 * `GUEST_TABS`. Чисел нет (`null`) — в ряду все: пустые ли они, неизвестно. Ради одной вкладки
 * меню не заводим.
 */
export function splitGuestTabs(
  counts: Record<GuestTab, number> | null,
  keep: readonly GuestTab[],
): { shown: GuestTab[]; more: GuestTab[] } {
  const inRow = (t: GuestTab) => t === "all" || !counts || counts[t] > 0 || keep.includes(t);
  const more = GUEST_TABS.filter((t) => !inRow(t));
  return more.length > 1 ? { shown: GUEST_TABS.filter(inRow), more } : { shown: [...GUEST_TABS], more: [] };
}

/** Вкладка — статус гостя (не «Все» и не «Без визитов»). */
export function isGuestStatusTab(tab: GuestTab): tab is GuestStatus {
  return tab !== "all" && tab !== "none";
}

/**
 * Фильтр списка для вкладки: статус (`none` — «Без визитов») и сортировка по умолчанию —
 * «по вниманию» на вкладке статуса и «Без визитов» (там: с кем связались — внизу, остальные
 * по имени), по имени на «Все».
 */
export function guestTabQuery(tab: GuestTab): { status: (GuestStatus | "none")[]; sort: "attention" | "name" } {
  if (tab === "all") return { status: [], sort: "name" };
  if (tab === "none") return { status: ["none"], sort: "attention" };
  return { status: [tab], sort: "attention" };
}

/** Единица срока: кратное 30 дней — месяцы, иначе дни. */
function periodUnit(days: number): { n: number; one: string; few: string; many: string; gen1: string } {
  return days % 30 === 0
    ? { n: days / 30, one: "месяц", few: "месяца", many: "месяцев", gen1: "месяца" }
    : { n: days, one: "день", few: "дня", many: "дней", gen1: "дня" };
}

/** «последний месяц», «последние 3 месяца», «последние 90 дней» (после «за» / «в»). */
function lastPeriod(days: number): string {
  const u = periodUnit(days);
  return u.n === 1 ? `последний ${u.one}` : `последние ${num(u.n)} ${pluralRu(u.n, u.one, u.few, u.many)}`;
}

/** «месяц», «3 месяца», «90 дней» (после «за»). */
function plainPeriod(days: number): string {
  const u = periodUnit(days);
  return u.n === 1 ? u.one : `${num(u.n)} ${pluralRu(u.n, u.one, u.few, u.many)}`;
}

/** Родительный падеж после «больше», «от», «до»: 1 месяца, 2 месяцев, 21 месяца, 14 дней. */
function periodGen(days: number): string {
  const u = periodUnit(days);
  return `${num(u.n)} ${u.n % 10 === 1 && u.n % 100 !== 11 ? u.gen1 : u.many}`;
}

/** Дни в родительном падеже после «не меньше»: 1 дня, 21 дня, 14 дней. */
function daysGen(days: number): string {
  return `${num(days)} ${days % 10 === 1 && days % 100 !== 11 ? "дня" : "дней"}`;
}

/** «в 3 раза», «в 5 раз», «в 2,5 раза». */
function timesText(n: number): string {
  return `в ${num(n)} ${Number.isInteger(n) ? pluralRu(n, "раз", "раза", "раз") : "раза"}`;
}

/** «последний день», «последние 30 дней» — всегда днями. */
function dayLast(days: number): string {
  return days === 1 ? "последний день" : `последние ${num(days)} ${pluralRu(days, "день", "дня", "дней")}`;
}

const FACTOR_WORDS: Record<number, string> = { 2: "двух", 3: "трёх", 4: "четырёх", 5: "пяти" };

/**
 * Пояснение вкладки под рядом вкладок: что значит статус при порогах заведения (по умолчанию —
 * `defaultGuestStatusRules`). «Все» — без пояснения (null).
 */
export function guestTabExplanation(tab: GuestTab, r: GuestStatusRules = defaultGuestStatusRules): string | null {
  switch (tab) {
    case "all":
      return null;
    case "new":
      return `Был один раз, в ${dayLast(r.newDays)}.`;
    case "active":
      return "Ходит в своём обычном ритме.";
    case "returned":
      return `Пришёл после долгого перерыва, в ${dayLast(r.returnedDays)}.`;
    case "slowing": {
      const less =
        r.trendRatio === 0.5
          ? "вдвое меньше, чем"
          : `не больше ${Math.round(r.trendRatio * 100)}% от числа визитов`;
      return `За ${lastPeriod(r.trendDays)} визитов ${less} за ${plainPeriod(r.trendDays)} до этого (было хотя бы ${num(r.trendMin)}).`;
    }
    case "cooling": {
      const longer = r.coolingFactor === 2 ? "вдвое дольше обычного" : `дольше обычного ${timesText(r.coolingFactor)}`;
      return `Не был ${longer} для себя (не меньше ${daysGen(r.coolingMinDays)}).`;
    }
    case "not_returned":
      return `Был один раз, от ${periodGen(r.newDays)} до ${periodGen(r.oneTimeDays)} назад.`;
    case "lost": {
      const f = FACTOR_WORDS[r.lostFactor] ?? num(r.lostFactor);
      return `Не был дольше ${f} своих обычных перерывов (не меньше ${daysGen(r.lostMinDays)}).`;
    }
    case "one_time":
      return r.oneTimeDays === 180
        ? "Был один раз, больше полугода назад."
        : `Был один раз, больше ${periodGen(r.oneTimeDays)} назад.`;
    case "none":
      return "В базе есть, но визитов в этом заведении по чекам и резервам нет.";
  }
}
