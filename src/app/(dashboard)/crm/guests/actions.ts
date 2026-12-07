"use server";
import { after } from "next/server";
import { z } from "zod";
import { createClient, getCachedActiveAccountId, getCachedPermissions } from "@/lib/supabase/server";
import { asLooseDb } from "@/lib/supabase/loose";
import { createAdminClient } from "@/lib/supabase/admin";
import { quickRestoCustomerUrl } from "@/lib/guests/qr-link";
import {
  guestDataSchema,
  guestRulesSchema,
  type Guest,
  type GuestDetail,
  type GuestList,
  type GuestFilters,
  type GuestConfiguration,
  type GuestFriend,
  type GuestNote,
  type GuestPhoneMatch,
  type GuestPhoneMatchList,
  NOTION_PREF_KEYS,
} from "@/lib/guests/types";
import { parseGuestVisits, type GuestVisits } from "@/lib/guests/visits";
import { parseGuestPortrait, type GuestPortrait } from "@/lib/guests/portrait";
import { TASTE_LIMITS, parseTasteConfig, type TasteConfig } from "@/lib/guests/taste";
import { GUEST_STATUS_CODES } from "@/lib/guests/status";
import { usualTimeText } from "@/lib/guests/usual-time";
import { refreshGuestMetricsQuietly } from "@/lib/guests/metrics";
import { formatPhoneDisplay } from "@/lib/format/phone";
import { mediaUrl } from "@/lib/storage/media";
import { actionResult, type ActionResult } from "@/lib/actions/result";
import {
  CONTACT_CHANNELS,
  CONTACT_OUTCOME_MAX,
  WIN_BACK_TABS,
  parseWinBack,
  todayIn,
  type ContactChannel,
  type WinBackList,
  type WinBackRow,
  type WinBackTab,
} from "@/lib/guests/win-back";
function readValue<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw Error("Проверьте заполнение полей карточки и настроек гостей");
  return result.data;
}
async function scope(expected?: string) {
  const client = await createClient(),
    db = asLooseDb(client),
    account = await getCachedActiveAccountId();
  const {
    data: { user },
  } = await client.auth.getUser();
  const venue = await db.rpc("get_active_venue_id");
  if (!user || !account || venue.error || !venue.data)
    throw Error("Нет доступа к гостям");
  if (expected && readValue(z.string().uuid(), expected) !== venue.data)
    throw Error("Заведение изменилось. Обновите страницу");
  return { client, db, account, venueId: String(venue.data) };
}
async function photo<T extends Guest>(
  s: Awaited<ReturnType<typeof scope>>,
  g: T,
): Promise<T> {
  const path = g.data.photoPath;
  if (!path || !path.startsWith(`${s.account}/`))
    return { ...g, photoUrl: null };
  // Гость один на сеть: фото видно из любого заведения аккаунта (и прежние пути
  // <аккаунт>/<заведение>/…, и новые <аккаунт>/guests/…). Гость пришёл из RPC
  // активного аккаунта, файл читается от имени пользователя по правилам
  // хранилища. Постоянный адрес — браузер держит фото месяц.
  return { ...g, photoUrl: mediaUrl("crm-guest-photos", path) };
}
async function loadGuestsImpl(
  filters: GuestFilters,
  expectedVenue?: string,
): Promise<GuestList> {
  const s = await scope(expectedVenue);
  const f = readValue(
    z
      .object({
        search: z.string().max(120),
        group: z.string().max(500),
        birthday: z.enum(["", "today", "upcoming"]),
        archived: z.boolean(),
        page: z.number().int().min(0).max(100000),
        size: z.union([z.literal(25), z.literal(50), z.literal(100)]),
        sort: z.enum(["name", "group", "birthday", "updated", "since", "lastVisit", "checks"]),
        desc: z.boolean(),
        regular: z.boolean().nullable().optional(),
        absent: z.enum(["", "30", "60", "90", "never"]).optional(),
        hasNotes: z.boolean().nullable().optional(),
        status: z.array(z.enum(GUEST_STATUS_CODES)).max(GUEST_STATUS_CODES.length).optional(),
      })
      .strict(),
    filters,
  );
  const r = await s.db.rpc("crm_guest_list", {
    p_venue: s.venueId,
    p_search: f.search,
    p_group: f.group,
    p_birthday: f.birthday,
    p_archived: f.archived,
    p_page: f.page,
    p_size: f.size,
    p_sort: f.sort,
    p_desc: f.desc,
    // Новые фильтры (475) — только заданные: без них вызов тот же, что до миграции.
    ...(f.regular != null && { p_regular: f.regular }),
    ...(f.absent && { p_absent: f.absent }),
    ...(f.hasNotes != null && { p_has_notes: f.hasNotes }),
    // Фильтр по статусу (481) — тоже только заданный.
    ...(f.status && f.status.length > 0 && { p_status: f.status }),
  });
  if (r.error) throw Error(r.error.message);
  const data = r.data as GuestList;
  return {
    ...data,
    rows: await Promise.all(data.rows.map((g) => photo(s, g))),
  };
}
async function loadGuestImpl(
  venue: string,
  id: string,
  before?: number,
): Promise<GuestDetail> {
  const s = await scope(venue);
  const guestId = readValue(z.string().uuid(), id);
  // Карточка, «владелец ли», «последний визит» и частые часы, заметки и знакомые — одним
  // заходом, параллельно. Заметки и знакомые база отдаёт только с правом на подробности;
  // без него — ошибка, и карточка просто без этих блоков.
  const [r, owner, perms, visits, notes, friends, qrLogin] = await Promise.all([
    s.db.rpc("crm_guest_detail", { p_venue: s.venueId, p_id: guestId, p_before: before ?? null }),
    s.db.rpc("is_account_owner", { p_account_id: s.account }),
    getCachedPermissions(),
    s.db.rpc("crm_guest_visit_extras", { p_venue: s.venueId, p_guests: [guestId], p_before: null }),
    s.db.rpc("crm_guest_notes", { p_venue: s.venueId, p_guest: guestId }),
    s.db.rpc("crm_guest_friends", { p_venue: s.venueId, p_guest: guestId }),
    // Логин Quick Resto — для ссылки на карточку клиента в бэк-офисе (как у актов списания).
    asLooseDb(createAdminClient())
      .from<{ login: string }>("integration_connections")
      .select("login")
      .eq("account_id", s.account)
      .eq("provider", "quickresto")
      .eq("status", "active")
      .maybeSingle(),
  ]);
  if (r.error) throw Error(r.error.message);
  const g = await photo(s, r.data as GuestDetail);
  // Ссылка — только тем, кто видит подробности гостя (ID в Quick Resto показывается так же);
  // логин читает сервер, наружу уходит лишь готовый адрес.
  g.qrUrl = g.canDetails ? quickRestoCustomerUrl(qrLogin.error ? null : qrLogin.data?.login, g.qrId) : null;
  g.canBenefits = owner.data === true;
  g.canMerge = owner.data === true;
  g.canNote = g.canDetails && (perms.includes("crm.manage_reservations") || perms.includes("crm.manage_guests"));
  // Не получилось прочитать дополнительное — карточка без этих строк, а не ошибка.
  g.notes = g.canDetails && !notes.error ? parseNotes(notes.data) : [];
  g.friends = g.canDetails && !friends.error
    ? friendListSchema.catch([]).parse(friends.data).map((f) => ({
        id: f.id,
        name: f.name,
        // Фото — только из хранилища этого аккаунта, как у самого гостя (`photo`).
        photoUrl: f.photoPath?.startsWith(`${s.account}/`) ? mediaUrl("crm-guest-photos", f.photoPath) : null,
      }))
    : [];
  const v = visitSchema.safeParse(visits.error ? null : visits.data);
  if (!v.success) return { ...g, lastVisit: null, today: null, usualTime: null };
  const own = v.data.guests[0];
  return {
    ...g,
    lastVisit: own?.lastVisit ?? null,
    today: v.data.today,
    usualTime: own ? usualTimeText(own.arrivals ?? [], v.data.dayStart ?? 0) : null,
  };
}
async function loadGuestVisitsImpl(venue: string, id: string): Promise<GuestVisits> {
  const s = await scope(venue),
    r = await s.db.rpc("crm_guest_visits", {
      p_venue: s.venueId,
      p_id: readValue(z.string().uuid(), id),
    });
  if (r.error) throw Error(r.error.message);
  return parseGuestVisits(r.data);
}
/**
 * Портрет гостя по чекам и резервам (миграция 489) — отдельно от карточки: его сбой не
 * ломает страницу, блок портрета просто говорит, что не загрузился.
 */
async function loadGuestPortraitImpl(venue: string, id: string): Promise<GuestPortrait> {
  const s = await scope(venue),
    r = await s.db.rpc("crm_guest_portrait_get", {
      p_venue: s.venueId,
      p_guest: readValue(z.string().uuid(), id),
    });
  if (r.error) throw Error(r.error.message);
  return parseGuestPortrait(r.data);
}
const visitSchema = z.object({
  today: z.string(),
  dayStart: z.number().optional(),
  guests: z.array(
    z.object({
      lastVisit: z.string().nullable(),
      arrivals: z.array(z.tuple([z.number(), z.number()])).optional(),
    }),
  ),
});
const noteSchema = z.object({
  id: z.string(),
  body: z.string(),
  createdAt: z.string(),
  reservationId: z.string().nullable(),
  reservationDate: z.string().nullable(),
  author: z.string().nullable().transform((v) => v ?? "Сотрудник"),
  canDelete: z.boolean().nullable().transform((v) => v === true),
});
/** Лента заметок: одна кривая строка пропускается, а не роняет всю ленту. */
function parseNotes(data: unknown): GuestNote[] {
  return (Array.isArray(data) ? data : []).flatMap((row) => {
    const n = noteSchema.safeParse(row);
    return n.success ? [n.data] : [];
  });
}
const friendListSchema = z.array(z.object({ id: z.string(), name: z.string(), photoPath: z.string().nullish() }));
async function saveGuestImpl(input: {
  venue: string;
  action: "create" | "update" | "archive" | "restore";
  id: string | null;
  revision: number;
  request: string;
  patch: unknown;
  reason: string;
}): Promise<{
  id: string;
  revision: number;
  /** Создание с этим ключом уже прошло (форма восстановлена после обновления): вернулся созданный гость (479). */
  repeated?: boolean;
}> {
  const s = await scope(input.venue);
  const patch =
    input.action === "create"
      ? readValue(guestDataSchema, input.patch)
      : readValue(guestDataSchema.partial(), input.patch);
  const r = await s.db.rpc("crm_guest_command", {
    p_venue: s.venueId,
    p_action: readValue(
      z.enum(["create", "update", "archive", "restore"]),
      input.action,
    ),
    p_id: input.id === null ? null : readValue(z.string().uuid(), input.id),
    p_revision: readValue(z.number().int().min(0), input.revision),
    p_request: readValue(z.string().uuid(), input.request),
    p_patch: patch,
    p_reason: readValue(z.string().trim().min(1).max(1000), input.reason),
  });
  if (r.error) throw Error(r.error.message);
  return r.data as {
    id: string;
    revision: number;
    repeated?: boolean;
  };
}
async function guestConfigurationImpl(
  venue: string,
): Promise<GuestConfiguration> {
  const s = await scope(venue),
    r = await s.db.rpc("crm_guest_configuration", { p_venue: s.venueId });
  if (r.error) throw Error(r.error.message);
  return r.data as GuestConfiguration;
}
async function saveGuestRulesImpl(
  venue: string,
  version: number,
  config: unknown,
  reason: string,
) {
  const s = await scope(venue),
    r = await s.db.rpc("crm_guest_save_rules", {
      p_venue: s.venueId,
      p_version: readValue(z.number().int().min(0), version),
      p_config: readValue(guestRulesSchema, config),
      p_reason: readValue(z.string().trim().min(1).max(1000), reason),
    });
  if (r.error) throw Error(r.error.message);
}
/** Вкусовые категории и группы меню (миграция 489) — владельцу. */
async function loadGuestTasteImpl(venue: string): Promise<TasteConfig> {
  const s = await scope(venue),
    r = await s.db.rpc("crm_guest_taste_config", { p_venue: s.venueId });
  if (r.error) throw Error(r.error.message);
  return parseTasteConfig(r.data);
}
const tasteSaveSchema = z
  .object({
    categories: z
      .array(z.object({ id: z.string().uuid(), name: z.string().trim().min(1).max(TASTE_LIMITS.name) }).strict())
      .max(TASTE_LIMITS.categories),
    groups: z
      .array(z.object({ id: z.string().uuid(), categoryId: z.string().uuid().nullable(), ignored: z.boolean() }).strict())
      .max(5000),
  })
  .strict();
/**
 * Сохранение полной заменой; база проверяет версию, пишет журнал и сразу пересчитывает
 * выжимку портрета в метриках заведения. Возвращает новую версию и свежую настройку — экран
 * берёт её, а не ждёт обновления страницы. Запись прошла, а перечитать не удалось — config
 * null: экран говорит «сохранено», а не «не удалось сохранить».
 */
async function saveGuestTasteImpl(
  venue: string,
  version: number,
  config: unknown,
): Promise<{ version: number; config: TasteConfig | null }> {
  const s = await scope(venue),
    r = await s.db.rpc("crm_guest_taste_save", {
      p_venue: s.venueId,
      p_config: readValue(tasteSaveSchema, config),
      p_version: readValue(z.number().int().min(0), version),
    });
  if (r.error) throw Error(r.error.message);
  const saved = typeof r.data === "number" ? r.data : Number(r.data);
  try {
    return { version: saved, config: await loadGuestTasteImpl(s.venueId) };
  } catch (e) {
    console.error(e);
    return { version: saved, config: null };
  }
}
async function readGuestsImpl(venue: string) {
  const s = await scope(venue),
    r = await s.db.rpc("crm_guest_request", { p_venue: s.venueId });
  if (r.error) throw Error(r.error.message);
  return String(r.data);
}
async function uploadGuestPhotoImpl(venue: string, form: FormData) {
  const s = await scope(venue);
  // То же условие, что canManage списка и карточки: менять гостей и видеть подробности.
  // Права активного заведения одним запросом на всё дерево (list_my_permissions), а не
  // расчёт списка гостей ради одного признака.
  const perms = await getCachedPermissions();
  if (!perms.includes("crm.manage_guests") || !perms.includes("crm.view_guest_details"))
    throw Error("Нет доступа к изменению гостей");
  const f = form.get("photo");
  if (!(f instanceof File) || f.size === 0 || f.size > 5242880)
    throw Error("Выберите фотографию до 5 МБ");
  const b = new Uint8Array(await f.arrayBuffer());
  let ext: string, type: string;
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) {
    ext = "jpg";
    type = "image/jpeg";
  } else if ([137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => b[i] === v)) {
    ext = "png";
    type = "image/png";
  } else if (
    b.length >= 12 &&
    String.fromCharCode(...b.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...b.slice(8, 12)) === "WEBP"
  ) {
    ext = "webp";
    type = "image/webp";
  } else throw Error("Поддерживаются фотографии JPEG, PNG и WebP");
  const path = `${s.account}/guests/${crypto.randomUUID()}.${ext}`,
    r = await s.client.storage
      .from("crm-guest-photos")
      .upload(path, b, { contentType: type, upsert: false });
  if (r.error) throw Error("Не удалось загрузить фотографию");
  return { path, url: mediaUrl("crm-guest-photos", path) };
}

/** «Совпадения телефона» и объединение карточек открыты только владельцу аккаунта. */
async function isOwner(s: Awaited<ReturnType<typeof scope>>) {
  const r = await s.db.rpc("is_account_owner", { p_account_id: s.account });
  return !r.error && r.data === true;
}
const NOT_OWNER = "Совпадения телефона разбирает только владелец аккаунта";
// Пара из базы: проверяем то, на что опирается экран; кривая строка пропускается,
// а не роняет весь список. Остальные поля гостя — как у списка гостей.
const matchSideSchema = z
  .object({ id: z.string().uuid(), data: z.object({}).passthrough(), visits: z.number().int().min(0) })
  .passthrough();
const matchRowSchema = z.object({ a: matchSideSchema, b: matchSideSchema });
async function loadGuestPhoneMatchesImpl(expectedVenue?: string): Promise<GuestPhoneMatchList> {
  const s = await scope(expectedVenue);
  if (!(await isOwner(s))) return { venueId: s.venueId, canReview: false, open: 0, rows: [] };
  const r = await s.db.rpc("crm_guest_phone_matches", { p_venue: s.venueId });
  if (r.error) throw Error(r.error.message);
  const data = r.data as { open?: unknown; rows?: unknown };
  const rows = (Array.isArray(data?.rows) ? data.rows : []).flatMap((row) => {
    const p = matchRowSchema.safeParse(row);
    return p.success ? [p.data as unknown as GuestPhoneMatch] : [];
  });
  return {
    venueId: s.venueId,
    canReview: true,
    open: typeof data?.open === "number" ? data.open : rows.length,
    rows: await Promise.all(rows.map(async (p) => ({ a: await photo(s, p.a), b: await photo(s, p.b) }))),
  };
}

// Действия, вызываемые из браузера, не бросают исключение: в рабочей сборке
// Next.js заменил бы русский текст ошибки (например, «Гость с таким телефоном
// уже есть») английской заглушкой. Клиент разворачивает результат `unwrapAction`.
/** Заметка сотрудника о госте: добавить (id — ключ запроса) или удалить (id — заметка). */
export async function guestNoteCommand(input: {
  venue: string;
  action: "add" | "delete";
  id: string;
  guest: string;
  reservation?: string | null;
  body?: string;
}): Promise<ActionResult<{ id: string }>> {
  return actionResult(async () => {
    const s = await scope(input.venue);
    const f = readValue(
      z.object({
        action: z.enum(["add", "delete"]),
        id: z.string().uuid(),
        guest: z.string().uuid(),
        reservation: z.string().uuid().nullable().optional(),
        body: z.string().max(1000).optional(),
      }),
      input,
    );
    const r = await s.db.rpc("crm_guest_note_command", {
      p_venue: s.venueId,
      p_action: f.action,
      p_id: f.id,
      p_guest: f.guest,
      p_reservation: f.reservation ?? null,
      p_body: f.body ?? null,
    });
    if (r.error) throw Error(r.error.message);
    return { id: String((r.data as { id?: unknown })?.id ?? f.id) };
  }, input.action === "add" ? "Не удалось сохранить заметку" : "Не удалось удалить заметку");
}
/** Заметки гостя (новые сверху); `reservation` — только этого резерва. */
export async function loadGuestNotes(venue: string, guest: string, reservation?: string | null): Promise<ActionResult<GuestNote[]>> {
  return actionResult(async () => {
    const s = await scope(venue);
    const r = await s.db.rpc("crm_guest_notes", {
      p_venue: s.venueId,
      p_guest: readValue(z.string().uuid(), guest),
      p_reservation: reservation ? readValue(z.string().uuid(), reservation) : null,
    });
    if (r.error) throw Error(r.error.message);
    return parseNotes(r.data);
  }, "Не удалось загрузить заметки о госте");
}
/** Отметить знакомство гостей или снять его. */
export async function guestFriendCommand(input: {
  venue: string;
  action: "add" | "remove";
  guest: string;
  friend: string;
}): Promise<ActionResult<{ changed: boolean }>> {
  return actionResult(async () => {
    const s = await scope(input.venue);
    const f = readValue(
      z.object({ action: z.enum(["add", "remove"]), guest: z.string().uuid(), friend: z.string().uuid() }),
      input,
    );
    const r = await s.db.rpc("crm_guest_friend_command", {
      p_venue: s.venueId,
      p_action: f.action,
      p_guest: f.guest,
      p_friend: f.friend,
    });
    if (r.error) throw Error(r.error.message);
    return { changed: (r.data as { changed?: unknown })?.changed === true };
  }, "Не удалось сохранить знакомство");
}
/**
 * Подсказки для «Настольных игр» и «Игр PlayStation»: различные значения поля
 * у живых гостей аккаунта (не больше 500 на поле, по алфавиту).
 */
export async function loadGuestGameSuggestions(
  venue: string,
): Promise<ActionResult<{ boardGames: string[]; consoleGames: string[] }>> {
  return actionResult(async () => {
    const s = await scope(venue);
    const [board, playstation] = await Promise.all(
      (["boardGames", "consoleGames"] as const).map((key) =>
        s.db.rpc("crm_guest_option_values", { p_venue: s.venueId, p_key: key }),
      ),
    );
    if (board.error) throw Error(board.error.message);
    if (playstation.error) throw Error(playstation.error.message);
    const list = z.array(z.string()).catch([]);
    return { boardGames: list.parse(board.data), consoleGames: list.parse(playstation.data) };
  }, "Не удалось загрузить варианты игр");
}
/**
 * Убрать устаревшую отметку «Из Notion»: одно значение (`value`) или всю строку
 * (`value: null`). Ревизия гостя не меняется — карточку после этого перечитывают.
 */
export async function removeGuestNotionPref(input: {
  venue: string;
  guest: string;
  key: string;
  value: string | null;
}): Promise<ActionResult<{ removed: number }>> {
  return actionResult(async () => {
    const s = await scope(input.venue);
    const f = readValue(
      z
        .object({
          venue: z.string(),
          guest: z.string().uuid(),
          key: z.enum(NOTION_PREF_KEYS),
          // Длину отметки база не ограничивает: здесь только защита от огромного запроса.
          value: z.string().trim().min(1).max(100000).nullable(),
        })
        .strict(),
      input,
    );
    const r = await s.db.rpc("crm_guest_notion_pref_remove", {
      p_venue: s.venueId,
      p_guest: f.guest,
      p_key: f.key,
      p_value: f.value,
    });
    if (r.error) throw Error(r.error.message);
    const removed = (r.data as { removed?: unknown })?.removed;
    return { removed: typeof removed === "number" ? removed : 0 };
  }, "Не удалось убрать отметку");
}
/** Поиск гостей по имени для «Знакомых» (первые 10 из базы гостей). */
export async function findGuests(venue: string, query: string): Promise<ActionResult<GuestFriend[]>> {
  return actionResult(async () => {
    const q = readValue(z.string().max(120), query).trim();
    if (q.length < 2) return [];
    const list = await loadGuestsImpl(
      { search: q, group: "", birthday: "", archived: false, page: 0, size: 25, sort: "name", desc: false },
      venue,
    );
    // Подсказка, чтобы различать двух «Анн»: телефон (с правом на подробности) или группа.
    // Контакты список не отдаёт — телефон приходит отдельным полем строки (475).
    return list.rows.slice(0, 10).map((g) => {
      const phone = list.canDetails ? g.phone : null;
      return {
        id: g.id,
        name: g.data.name ?? "без имени",
        hint: phone ? formatPhoneDisplay(phone) : (g.data.groupTitle ?? null),
        photoUrl: g.photoUrl ?? null,
      };
    });
  }, "Не удалось найти гостей");
}

export async function loadGuests(
  filters: GuestFilters,
  expectedVenue?: string,
): Promise<ActionResult<GuestList>> {
  return actionResult(() => loadGuestsImpl(filters, expectedVenue), "Не удалось загрузить гостей");
}
export async function loadGuest(
  venue: string,
  id: string,
  before?: number,
): Promise<ActionResult<GuestDetail>> {
  return actionResult(() => loadGuestImpl(venue, id, before), "Не удалось открыть карточку гостя");
}
export async function loadGuestVisits(
  venue: string,
  id: string,
): Promise<ActionResult<GuestVisits>> {
  return actionResult(() => loadGuestVisitsImpl(venue, id), "Не удалось загрузить визиты гостя");
}
export async function loadGuestPortrait(
  venue: string,
  id: string,
): Promise<ActionResult<GuestPortrait>> {
  return actionResult(() => loadGuestPortraitImpl(venue, id), "Не удалось загрузить портрет гостя");
}
export async function saveGuest(
  input: Parameters<typeof saveGuestImpl>[0],
): Promise<ActionResult<{ id: string; revision: number; repeated?: boolean }>> {
  return actionResult(() => saveGuestImpl(input), "Не удалось сохранить карточку гостя");
}
export async function guestConfiguration(
  venue: string,
): Promise<ActionResult<GuestConfiguration>> {
  return actionResult(() => guestConfigurationImpl(venue), "Не удалось загрузить настройки гостей");
}
export async function saveGuestRules(
  venue: string,
  version: number,
  config: unknown,
  reason: string,
): Promise<ActionResult<void>> {
  return actionResult(() => saveGuestRulesImpl(venue, version, config, reason), "Не удалось сохранить настройки гостей");
}
export async function loadGuestTaste(venue: string): Promise<ActionResult<TasteConfig>> {
  return actionResult(() => loadGuestTasteImpl(venue), "Не удалось загрузить вкусовые категории");
}
export async function saveGuestTaste(
  venue: string,
  version: number,
  config: unknown,
): Promise<ActionResult<{ version: number; config: TasteConfig | null }>> {
  return actionResult(() => saveGuestTasteImpl(venue, version, config), "Не удалось сохранить вкусовые категории");
}
export async function readGuests(venue: string): Promise<ActionResult<string>> {
  return actionResult(() => readGuestsImpl(venue), "Не удалось запустить обновление гостей");
}
export async function uploadGuestPhoto(
  venue: string,
  form: FormData,
): Promise<ActionResult<{ path: string; url: string }>> {
  return actionResult(() => uploadGuestPhotoImpl(venue, form), "Не удалось загрузить фотографию");
}
/** Пары «Совпадений телефона» (только владельцу); `expectedVenue` — заведение экрана. */
export async function loadGuestPhoneMatches(expectedVenue?: string): Promise<ActionResult<GuestPhoneMatchList>> {
  return actionResult(() => loadGuestPhoneMatchesImpl(expectedVenue), "Не удалось загрузить совпадения телефона");
}
/**
 * Сколько пар в «Совпадениях телефона» — для кнопки в списке гостей. Список читается
 * параллельно, поэтому владельца проверяем здесь: не владельцу — 0 без подсчёта пар.
 */
export async function guestPhoneMatchCount(expectedVenue?: string): Promise<ActionResult<number>> {
  return actionResult(async () => {
    const s = await scope(expectedVenue);
    if (!(await isOwner(s))) return 0;
    const r = await s.db.rpc("crm_guest_phone_match_count", { p_venue: s.venueId });
    if (r.error) throw Error(r.error.message);
    return typeof r.data === "number" ? r.data : 0;
  }, "Не удалось узнать число совпадений телефона");
}
/** «Разные люди»: пара больше не показывается. `changed: false` — её уже отметили. */
export async function markGuestsNotDuplicate(input: {
  venue?: string;
  a: string;
  b: string;
}): Promise<ActionResult<{ changed: boolean }>> {
  return actionResult(async () => {
    const s = await scope(input.venue);
    if (!(await isOwner(s))) throw Error(NOT_OWNER);
    const f = readValue(
      z.object({ venue: z.string().uuid().optional(), a: z.string().uuid(), b: z.string().uuid() }).strict(),
      input,
    );
    const r = await s.db.rpc("crm_guest_not_duplicate", { p_venue: s.venueId, p_a: f.a, p_b: f.b });
    if (r.error) throw Error(r.error.message);
    return { changed: (r.data as { changed?: unknown })?.changed === true };
  }, "Не удалось сохранить решение");
}
/**
 * Объединить карточки: `keep` остаётся, `drop` переносится в неё и уходит в архив.
 * `request` — ключ запроса: повтор после сбоя сети вернёт прежний ответ, а не объединит дважды.
 */
export async function mergeGuests(input: {
  venue?: string;
  keep: string;
  drop: string;
  request: string;
}): Promise<ActionResult<{ id: string; revision: number }>> {
  return actionResult(async () => {
    const s = await scope(input.venue);
    const f = readValue(
      z
        .object({
          venue: z.string().uuid().optional(),
          keep: z.string().uuid(),
          drop: z.string().uuid(),
          request: z.string().uuid(),
        })
        .strict(),
      input,
    );
    // Владельца проверяет база (crm_guest_merge, 458) — с русским текстом отказа.
    const r = await s.db.rpc("crm_guest_merge", {
      p_venue: s.venueId,
      p_keep: f.keep,
      p_drop: f.drop,
      p_request: f.request,
    });
    if (r.error) throw Error(r.error.message);
    const d = r.data as { id?: unknown; revision?: unknown };
    // Статус оставшейся карточки — по визитам обеих сразу (объединённая статуса не имеет).
    // После ответа (after): объединение уже прошло, ждать пересчёта незачем; сбой — в лог.
    const venueId = s.venueId;
    after(() => refreshGuestMetricsQuietly(venueId, [f.keep, f.drop]));
    return { id: String(d?.id ?? f.keep), revision: typeof d?.revision === "number" ? d.revision : 0 };
  }, "Не удалось объединить карточки");
}

// ── «Кого вернуть» (миграция 500) ───────────────────────────────────────

/** Строка «Кого вернуть» с готовым адресом фото (как у списка гостей). */
export type WinBackViewRow = WinBackRow & { photoUrl: string | null };
export type WinBackView = Omit<WinBackList, "rows"> & {
  venueId: string;
  /** Пояс заведения (по нему — `today`). */
  timezone: string;
  /** Сегодня в поясе заведения (`YYYY-MM-DD`): год в датах показывается, только если он другой. */
  today: string;
  page: number;
  size: 25 | 50 | 100;
  rows: WinBackViewRow[];
};
const winBackQuerySchema = z
  .object({
    tab: z.enum(WIN_BACK_TABS),
    page: z.number().int().min(0).max(100000),
    size: z.union([z.literal(25), z.literal(50), z.literal(100)]),
  })
  .strict();
async function venueTimezone(s: Awaited<ReturnType<typeof scope>>) {
  const r = await s.db.from<{ timezone: string | null }>("venues").select("timezone").eq("id", s.venueId).maybeSingle();
  return (!r.error && r.data?.timezone) || "Europe/Moscow";
}
/** Список «Кого вернуть»: вкладка, страница и числа на всех вкладках. `expectedVenue` — заведение экрана. */
export async function loadWinBack(
  query: { tab: WinBackTab; page: number; size: 25 | 50 | 100 },
  expectedVenue?: string,
): Promise<ActionResult<WinBackView>> {
  return actionResult(async () => {
    const s = await scope(expectedVenue);
    const q = readValue(winBackQuerySchema, query);
    const [r, timezone] = await Promise.all([
      s.db.rpc("crm_guest_win_back", { p_venue: s.venueId, p_tab: q.tab, p_page: q.page, p_size: q.size }),
      venueTimezone(s),
    ]);
    if (r.error) throw Error(r.error.message);
    const list = parseWinBack(r.data);
    return {
      ...list,
      venueId: s.venueId,
      timezone,
      today: todayIn(timezone),
      page: q.page,
      size: q.size,
      rows: list.rows.map((g) => ({
        ...g,
        // Фото — только из хранилища этого аккаунта, как у списка гостей (`photo`).
        photoUrl: g.photoPath?.startsWith(`${s.account}/`) ? mediaUrl("crm-guest-photos", g.photoPath) : null,
      })),
    };
  }, "Не удалось загрузить список «Кого вернуть»");
}
/**
 * Сколько гостей на вкладке «Остывают» — для кнопки в списке гостей. Без права на
 * подробности гостей — 0 без запроса (база такому и не ответит).
 */
export async function guestWinBackCount(expectedVenue?: string): Promise<ActionResult<number>> {
  return actionResult(async () => {
    // Сначала право (кэш запроса): без него ни заведения, ни подсчёта не читаем.
    const perms = await getCachedPermissions();
    if (!perms.includes("crm.view_guest_details")) return 0;
    const s = await scope(expectedVenue);
    const r = await s.db.rpc("crm_guest_win_back_count", { p_venue: s.venueId });
    if (r.error) throw Error(r.error.message);
    return typeof r.data === "number" ? r.data : 0;
  }, "Не удалось узнать, сколько гостей остывает");
}
/**
 * «Связались», «Не беспокоить» и снятие отметки. `request` — ключ запроса на открытую форму
 * (окно «Связались», подтверждение): повтор с тем же ключом — прежний ответ, «Связались» с
 * поправленным вводом — записанный контакт с `repeated: true`.
 */
export async function guestContactCommand(input: {
  venue: string;
  action: "contacted" | "dnd_set" | "dnd_clear";
  guest: string;
  channel?: ContactChannel | null;
  outcome?: string | null;
  request: string;
}): Promise<ActionResult<{ guestId: string; repeated: boolean }>> {
  return actionResult(async () => {
    const s = await scope(input.venue);
    const f = readValue(
      z
        .object({
          venue: z.string(),
          action: z.enum(["contacted", "dnd_set", "dnd_clear"]),
          guest: z.string().uuid(),
          channel: z.enum(CONTACT_CHANNELS).nullable().optional(),
          // Как в базе: до 300 знаков после обрезки пробелов.
          outcome: z.string().trim().max(CONTACT_OUTCOME_MAX).nullable().optional(),
          request: z.string().uuid(),
        })
        .strict(),
      input,
    );
    const contacted = f.action === "contacted";
    const r = await s.db.rpc("crm_guest_contact_command", {
      p_venue: s.venueId,
      p_action: f.action,
      p_guest: f.guest,
      p_channel: contacted ? (f.channel ?? null) : null,
      p_outcome: contacted ? f.outcome || null : null,
      p_request: f.request,
    });
    if (r.error) throw Error(r.error.message);
    const d = r.data as { guestId?: unknown; repeated?: unknown };
    return { guestId: typeof d?.guestId === "string" ? d.guestId : f.guest, repeated: d?.repeated === true };
  }, input.action === "contacted" ? "Не удалось отметить контакт" : "Не удалось сохранить «Не беспокоить»");
}
