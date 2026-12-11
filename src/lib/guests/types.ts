import { z } from "zod";
import { defaultGuestStatusRules, guestStatusRuleConflicts, type GuestStatus } from "./status.ts";
import type { GuestRowExtras } from "./win-back.ts";
/** Игр в списке гостя — не больше, длина названия — до (как проверяет база, миграция 462). */
export const GAMES_MAX = 50;
export const GAME_MAX_LENGTH = 100;
export const guestDataSchema = z
  .object({
    name: z.string().trim().min(1).max(500),
    contacts: z.string().max(4000).nullable().optional(),
    instagram: z.string().max(4000).nullable().optional(),
    gender: z.string().max(500).nullable().optional(),
    day: z.number().int().min(1).max(31).nullable().optional(),
    month: z.number().int().min(1).max(12).nullable().optional(),
    year: z.number().int().min(1900).max(2100).nullable().optional(),
    regular: z.boolean().nullable().optional(),
    recognized: z.boolean().nullable().optional(),
    sociability: z.string().max(4000).nullable().optional(),
    personality: z.array(z.string().max(500)).max(50).optional(),
    hobbies: z.array(z.string().max(500)).max(50).optional(),
    work: z.string().max(4000).nullable().optional(),
    alcohol: z.string().max(4000).nullable().optional(),
    channels: z.array(z.string().max(500)).max(50).optional(),
    benefits: z.array(z.string().max(500)).max(50).optional(),
    mobility: z.string().max(4000).nullable().optional(),
    note: z.string().max(4000).nullable().optional(),
    photoPath: z.string().max(300).nullable().optional(),
    // Хранятся колонками гостя (по ним ищем), в карточке приходят в data.
    logins: z
      .array(
        z
          .object({
            kind: z.enum(["telegram", "whatsapp", "instagram"]),
            value: z.string().trim().min(1).max(200),
          })
          .strict(),
      )
      .max(20)
      .optional(),
    cars: z.array(z.string().trim().min(1).max(20)).max(20).optional(),
    faceId: z.boolean().nullable().optional(),
    // Анкета во вкладке «Предпочтения»: варианты из базы гостей и новые, введённые сотрудником.
    boardGames: z.array(z.string().trim().min(1).max(GAME_MAX_LENGTH)).max(GAMES_MAX).optional(),
    consoleGames: z.array(z.string().trim().min(1).max(GAME_MAX_LENGTH)).max(GAMES_MAX).optional(),
  })
  .strict();
export type GuestLogin = NonNullable<z.infer<typeof guestDataSchema>["logins"]>[number];
export type GuestEditable = z.infer<typeof guestDataSchema>;
export type GuestData = Partial<GuestEditable> & {
  groupId?: number | null;
  groupTitle?: string | null;
  discountPercent?: number | null;
  issues?: string[];
  sourceMissing?: boolean;
};
export type Guest = {
  id: string;
  revision: number;
  qrId: number | null;
  legacyId: string | null;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  /**
   * «С нами с»: самая ранняя из дат — создание карточки или карточка в источнике (Notion, Glide).
   * Рабочая дата заведения (миграция 475), `YYYY-MM-DD`.
   */
  since: string;
  data: GuestData;
  photoUrl?: string | null;
};
/**
 * Карта Quick Resto гостя в заведении (миграция 523): номер клиента, учтённые чеки с картой,
 * их сумма и рабочая дата последнего (`YYYY-MM-DD`, null — чеков не было).
 */
export type GuestQrCard = { qrId: number; checks: number; turnover: number; lastCheckAt: string | null };
/**
 * Карточка пары в «Совпадениях телефона»: гость, число его резервов, на которые он пришёл
 * (без отменённых; чеки Quick Resto и Notion не считаются), и карта Quick Resto заведения
 * (null — карты нет или клиент пропал из Quick Resto).
 */
export type GuestPhoneMatchSide = Guest & { visits: number; qrCard: GuestQrCard | null };
/**
 * Пара карточек с одним телефоном: у `a` номер записан, у `b` тот же номер в контактах,
 * но записан быть не может — он уже у `a`. Если номер не записан ни у кого, `a` — самая
 * ранняя из карточек с этим номером (523). Пара определяется двумя гостями: её не хранят,
 * а считают заново при каждом чтении. `bothCards` — у обоих карта Quick Resto в одном
 * заведении сети (в том числе пропавшая из Quick Resto): объединить такие карточки нельзя
 * (то же условие, что в базе), экран их подсвечивает.
 */
export type GuestPhoneMatch = { a: GuestPhoneMatchSide; b: GuestPhoneMatchSide; bothCards: boolean };
/**
 * Пары «Совпадений телефона»: `open` — сколько всего, `bothCards` — из них с двумя картами
 * Quick Resto (они идут первыми), `rows` — не больше 200 первых.
 * `canReview: false` — не владелец: пар не читали, экран объясняет, что разбор — у владельца.
 */
export type GuestPhoneMatchList = {
  venueId: string;
  canReview: boolean;
  open: number;
  bothCards: number;
  rows: GuestPhoneMatch[];
};
/** Откуда пришёл гость: прежние базы и бот; даты — в самом источнике, рабочие даты заведения (`YYYY-MM-DD`, миграция 475: до начала дня — ещё вчера). */
export type GuestOrigin = {
  source: "glide" | "notion" | "bot";
  createdAt: string | null;
  updatedAt: string | null;
};
export type GuestHistory = {
  id: number;
  action: string;
  revision: number;
  actor_name: string;
  reason?: string;
  created_at: string;
  before_data?: GuestData | null;
  after_data?: GuestData | null;
};
export type GuestDetail = Guest & {
  history: GuestHistory[];
  canManage: boolean;
  canDetails: boolean;
  /** Карточка клиента в бэк-офисе Quick Resto; null — нет связи или подключения. */
  qrUrl?: string | null;
  /** «Исключения из правил» меняет только владелец аккаунта (миграция 441). */
  canBenefits?: boolean;
  /** Объединить с другой карточкой может только владелец аккаунта (миграция 458). */
  canMerge?: boolean;
  /** Может оставлять заметки о визитах (право на подробности и на резервы или гостей). */
  canNote?: boolean;
  /** Заметки сотрудников, новые сверху (с правом на подробности). */
  notes?: GuestNote[];
  /** Знакомые гостя — кого можно подсадить к кому. */
  friends?: GuestFriend[];
  /** «обычно пт–сб, 21:00–23:00» по резервам за полгода; null — привычки пока нет. */
  usualTime?: string | null;
  /**
   * Прошлый визит (раньше сегодняшнего рабочего дня): самая поздняя из дат — резерв, чек Quick Resto,
   * «Последний визит» Notion (то же правило, что в списке, миграция 475); рабочая дата YYYY-MM-DD;
   * null — визитов нет, дата неизвестна или не прочитан.
   */
  lastVisit?: string | null;
  /**
   * «Последний визит» — то же значение, что в строке списка гостей (`GuestListRow.lastVisitAt`):
   * с сегодняшним визитом, рабочая дата YYYY-MM-DD; null — визитов нет или дата неизвестна.
   * «Последний» в сводке страницы гостя (миграция 475).
   */
  lastVisitAt?: string | null;
  /** Рабочая дата заведения сейчас — от неё «9 дней назад». */
  today?: string | null;
  /** Источники гостя, ранние сверху. Только с правом на подробности: без него — `undefined`, а не «источников нет». */
  origins?: GuestOrigin[];
  /**
   * Кальянные предпочтения со страниц Notion: свойство («Крепость», «Миксы», …) → значения.
   * Только с правом на подробности; `{}` — свойств нет. Порядок свойств — `NOTION_PREF_KEYS`.
   */
  notionPrefs?: Record<string, string[]>;
  /**
   * Клиент Quick Resto этого заведения (тот же, что `qrId`): регистрация и чеки. Чеки — факты
   * визитов, их видит каждый, кто видит гостя; регистрация (`createdAt`) — только с правом на
   * подробности (миграция 475). `null` — связи нет или о клиенте ещё ничего не прочитано
   * (после полного прохода чеков клиент без статистики — 0 чеков).
   */
  qrStats?: GuestQrStats | null;
  /** Статус гостя в этом заведении (миграция 481): факт визитов, его видит каждый, кто видит гостя. */
  status?: GuestStatus | null;
  /** С какой рабочей даты статус такой (`YYYY-MM-DD`); null — неизвестно (например, с выкатки статусов). */
  statusSince?: string | null;
  /** Обычный перерыв между визитами, дней (медиана, может быть дробным); null — не посчитан. */
  intervalDays?: number | null;
  /** Визитов за 12 месяцев в этом заведении. */
  visits12m?: number | null;
  /**
   * «Не беспокоить» (миграция 500): гость внизу вкладки статуса, с ним не отмечают
   * контакты. Только с правом на подробности, иначе null.
   */
  dnd?: boolean | null;
};
/**
 * Регистрация и чеки клиента Quick Resto. Даты — рабочие даты заведения (`YYYY-MM-DD`, миграция 475: чек в 01:00 — вечер накануне).
 * `null` — не известно: дата не прочитана, а число чеков и первый чек — пока чеки не
 * прочитаны целиком.
 */
export type GuestQrStats = {
  createdAt: string | null;
  checks: number | null;
  firstCheckAt: string | null;
  lastCheckAt: string | null;
};
/** Свойства Notion для блока «Из Notion» во вкладке «Предпочтения» — в этом порядке. */
export const NOTION_PREF_KEYS = [
  "Крепость",
  "Миксы",
  "Любит",
  "Не любит",
  "Фрукты",
  "Премиум",
  "Любимые зоны",
  "Время посещения",
] as const;
/**
 * Какие свойства Notion блок «Из Notion» показывает (решение владельца 10.12.2026): кальянные
 * отметки (крепость, миксы, любит / не любит, фрукты, премиум) не показываются ни у кого —
 * кальян теперь из Telegram-бота. В базе они остаются, `NOTION_PREF_KEYS` по-прежнему
 * перечисляет все свойства снимка (удаление отметок принимает любое из них).
 */
export const NOTION_SHOWN_KEYS: readonly (typeof NOTION_PREF_KEYS)[number][] = ["Любимые зоны", "Время посещения"];
/** «Давно не был»: последний визит 30 / 60 / 90 дней назад или раньше (включительно) или «Не был ни разу» (`never`). */
export type GuestAbsent = "" | "30" | "60" | "90" | "never";
export type GuestFilters = {
  search: string;
  group: string;
  birthday: "" | "today" | "upcoming";
  archived: boolean;
  page: number;
  size: number;
  /**
   * `attention` — «по вниманию» на вкладке статуса (507; направление не действует),
   * `visits` — всего визитов в заведении.
   */
  sort: "name" | "group" | "birthday" | "updated" | "since" | "lastVisit" | "checks" | "attention" | "visits" | "avgCheck";
  desc: boolean;
  /** «Постоянный гость»: true — только постоянные, false — без отметки, null/не задано — все. */
  regular?: boolean | null;
  /** «Давно не был»; "" или не задано — без фильтра. */
  absent?: GuestAbsent;
  /** «Есть заметки» (заметки сотрудников). Только с правом на подробности: без него база фильтр не применяет. */
  hasNotes?: boolean | null;
  /**
   * Вкладка статуса (миграции 481, 507): гости с этим статусом; `["none"]` — «Без визитов»
   * (только одна, не вместе со статусами); пусто или не задано — без фильтра.
   */
  status?: (GuestStatus | "none")[];
};
/** Строка списка гостей: проекция без контактов и анкеты и столбцы списка (с 507 — и вкладок статусов). */
export type GuestListRow = Guest & GuestRowExtras & {
  /** Первый номер гостя «+7XXXXXXXXXX»; null — номера нет или нет права на подробности. */
  phone: string | null;
  /** Чеки клиента Quick Resto связи этого заведения; null — связи нет или чеки ещё не прочитаны целиком. */
  checks: number | null;
  /** «Последний визит»: самая поздняя из дат — наш визит, последний чек Quick Resto, «Последний визит» Notion; рабочая дата заведения `YYYY-MM-DD`. */
  lastVisitAt: string | null;
  /** Отметка «Постоянный гость». */
  regular: boolean;
  /** Статус гостя в этом заведении (миграция 481); null — визитов нет или ещё не посчитан. */
  status?: GuestStatus | null;
  /** С какой рабочей даты статус такой (`YYYY-MM-DD`); null — неизвестно. */
  statusSince?: string | null;
};
export type GuestList = {
  venueId: string;
  rows: GuestListRow[];
  groups: string[];
  total: number;
  today: string;
  canManage: boolean;
  canDetails: boolean;
  canConfigure: boolean;
};
/**
 * Пороги статусов гостей заведения (ключ `statuses` правил, миграция 481). Ключи и границы —
 * те же, что проверяет база (`crm_guest_status_limits`); отсутствующий ключ — значение по
 * умолчанию; пары порогов согласованы (`guestStatusRuleConflicts`).
 */
export const guestStatusRulesSchema = z
  .object({
    coolingFactor: z.number().min(1).max(10),
    coolingMinDays: z.number().int().min(1).max(730),
    lostFactor: z.number().min(1).max(10),
    lostMinDays: z.number().int().min(1).max(730),
    newDays: z.number().int().min(1).max(730),
    oneTimeDays: z.number().int().min(1).max(730),
    trendDays: z.number().int().min(1).max(730),
    trendRatio: z.number().min(0.1).max(0.9),
    trendMin: z.number().int().min(1).max(50),
    returnedDays: z.number().int().min(1).max(730),
    contactSnoozeDays: z.number().int().min(1).max(90),
  })
  .partial()
  .strict()
  // Пороги согласованы между собой (с подстановкой значений по умолчанию) — как в базе.
  .refine((v) => Object.keys(guestStatusRuleConflicts({ ...defaultGuestStatusRules, ...v })).length === 0, {
    message: "Проверьте пороги статусов гостей",
  });
export const guestRulesSchema = z
  .object({
    autoRead: z.boolean(),
    intervalMinutes: z.number().int().min(15).max(1440),
    birthdayToday: z.boolean(),
    birthdayUpcoming: z.boolean(),
    leadDays: z.number().int().min(1).max(60),
    groupTransitions: z.boolean(),
    groupId: z.number().int().positive(),
    birthdayHour: z.number().int().min(0).max(23),
    birthdayMinute: z.number().int().min(0).max(59),
    groupHour: z.number().int().min(0).max(23),
    groupMinute: z.number().int().min(0).max(59),
    /** Пороги статусов; без ключа — значения по умолчанию. Сохраняются вместе с правилами. */
    statuses: guestStatusRulesSchema.optional(),
  })
  .strict();
export type GuestRules = z.infer<typeof guestRulesSchema>;
export const defaultGuestRules: GuestRules = {
  autoRead: false,
  intervalMinutes: 60,
  birthdayToday: false,
  birthdayUpcoming: false,
  leadDays: 14,
  groupTransitions: false,
  groupId: 4,
  birthdayHour: 13,
  birthdayMinute: 12,
  groupHour: 13,
  groupMinute: 15,
};
export type GuestConfiguration = {
  venueId: string;
  checkedAt: string | null;
  rows: number;
  /** Последнее задание чтения гостей из Quick Resto (миграция 475). */
  job: {
    state: "pending" | "running" | "done" | "error";
    /** first — чтение, verify — проверочное чтение, publish — сохранение. */
    phase: "first" | "verify" | "publish";
    cursor: number;
    error: string | null;
    /** Когда задание поставлено в очередь. */
    queuedAt: string;
    /** Обработчик уже брал задание (иначе — ждёт в очереди). */
    started: boolean;
    /** Прочитано клиентов Quick Resto в текущем проходе (first / verify); null в других фазах и после завершения. */
    read: number | null;
    /** Клиентов всего: при сохранении — в этом чтении, при чтении — в прошлом сохранённом; null — неизвестно или задание закончилось. */
    total: number | null;
    /** Сохранено клиентов из total (фаза publish). */
    saving: number | null;
    /** Задание ждёт повтора после сбоя до этого времени. */
    retryAt: string | null;
    /**
     * Quick Resto попросил подождать (429 в любой полосе подключения): до этого времени задание
     * не берётся. Только у идущего задания; `undefined` — база раньше правок ревью 475.
     */
    pausedUntil?: string | null;
    /** Когда закончилось (state done или error). */
    finishedAt: string | null;
  } | null;
  /** Пояс заведения: время задания («В очереди с 21:46», «Готово 21:56») — по нему. Нет — пояс браузера. */
  timezone?: string | null;
  /**
   * Статистика клиентов Quick Resto (читается в фоне, только при автообновлении); нет — сборка
   * базы раньше миграции 475.
   */
  qrStats?: {
    /** У скольких клиентов прочитана дата регистрации. */
    dated: number;
    /** backfill — идёт первый полный проход чеков; incremental — дочитывание; null — чеки ещё не читались. */
    checksPhase: "backfill" | "incremental" | null;
    /** Строк накоплений прочитано в текущем проходе. */
    checksRead: number | null;
    /** Когда закончился первый полный проход чеков. */
    checksFullAt: string | null;
  };
  groups: { id: number; title: string; discountPercent: number }[];
  /** Действующие пороги статусов заведения (миграция 481) с подставленными значениями по умолчанию; нет — база раньше 481. */
  statusRules?: Partial<Record<string, number>>;
  versions: {
    id: string;
    version: number;
    config: GuestRules;
    reason: string;
    actor_name: string;
    created_at: string;
  }[];
};
export const guestFields: Record<string, string> = {
  name: "Имя",
  contacts: "Контакты",
  instagram: "Instagram",
  gender: "Пол",
  day: "День рождения",
  month: "Месяц рождения",
  year: "Год рождения",
  regular: "Постоянный гость",
  recognized: "Узнаём в лицо (прежняя отметка)",
  sociability: "Общительность",
  personality: "Тип личности",
  hobbies: "Хобби",
  work: "Место работы",
  alcohol: "Алкоголь",
  channels: "Каналы связи",
  benefits: "Исключения из правил",
  mobility: "Перемещения",
  note: "Заметки",
  photoPath: "Фотография",
  logins: "Мессенджеры",
  faceId: "Face ID",
  cars: "Автомобили",
  boardGames: "Настольные игры",
  consoleGames: "Игры PlayStation",
  groupId: "Группа Quick Resto",
  groupTitle: "Группа",
  discountPercent: "Скидка",
  sourceMissing: "Нет в источнике",
  issues: "Проверка сведений",
};
export const guestHistoryActions: Record<string, string> = {
  create: "Карточка создана",
  update: "Карточка изменена",
  archive: "Карточка в архиве",
  restore: "Карточка восстановлена",
  source_created: "Получена из Quick Resto",
  source_updated: "Обновлена из Quick Resto",
  source_missing: "Нет в текущей базе Quick Resto",
  legacy_imported: "Перенесена из Glide",
  notion_imported: "Перенесена из Notion",
  source_linked: "Связана с Quick Resto по телефону",
  phone_conflict: "Телефон совпал с другим гостем",
  merged_from: "Объединена с другой карточкой",
  merged_into: "Объединена в другую карточку",
  notion_pref_removed: "Удалена отметка Notion",
};

/** Заметка сотрудника о госте (о визите, если оставлена из резерва). */
export type GuestNote = {
  id: string;
  body: string;
  createdAt: string;
  reservationId: string | null;
  /** Рабочая дата резерва, YYYY-MM-DD. */
  reservationDate: string | null;
  author: string;
  /** Удалить может автор или владелец. */
  canDelete: boolean;
};
export type GuestFriend = {
  id: string;
  name: string;
  /** В поиске: телефон или группа — различить однофамильцев. */
  hint?: string | null;
  /** Мини-фото (постоянный адрес `/api/media`); null — фото нет. */
  photoUrl?: string | null;
};
