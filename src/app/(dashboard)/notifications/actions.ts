"use server";

import { createClient, getCachedUser, getCachedStationBrowserWorkstation } from "@/lib/supabase/server";
import { STATION_NOTIFICATION_PREFIX } from "@/lib/workstation/station-paths";
import { chunk } from "@/lib/supabase/fetch-all";

/**
 * Inline-action в notif'е (Notion-style). emit'ер кладёт actions[] в
 * payload, bell рендерит как кнопки, click диспатчит через action-
 * registry на client'е.
 *
 * Schema: { label, action_type, target_id?, payload? }. action_type —
 * dispatch-key для registry. target_id — entity на которую action
 * направлен (например, transaction_id для approve). payload — free-form
 * для action-specific data.
 */
export interface KbNotificationAction {
  label: string;
  action_type: string;
  target_id?: string;
  payload?: Record<string, unknown>;
}

export type NotificationPayload = {
  /** Сниппет содержания (≤180 chars) для preview-card. Может быть
   *  заголовком страницы, текстом коммента, суммой транзакции — что
   *  именно зависит от emit'ера. */
  preview?: string;
  /** Discriminator для preview-render'а в bell'е. */
  preview_kind?: string;
  /** Inline-actions массив. Если пусто — bell рендерит дефолтную
   *  кнопку «Открыть» (если есть link). */
  actions?: KbNotificationAction[];
  // Free-form additional fields per emitter.
  [key: string]: unknown;
};

export type Notification = {
  id:           string;
  type:         string;
  category:     string;
  title:        string;
  body:         string | null;
  link:         string | null;
  read:         boolean;
  archived_at:  string | null;
  actor_user_id: string | null;
  entity_type:  string | null;
  entity_id:    string | null;
  payload:      NotificationPayload;
  created_at:   string;
};

interface GetNotificationsArgs {
  /** Скоуп: 'active' = archived_at IS NULL (default), 'archived' = NOT NULL. */
  scope?: "active" | "archived";
  /** Cursor по created_at для load-more. */
  before?: string;
  /** Cursor по id — тай-брейкер для строк с одинаковым created_at.
   *  Bulk-вставки (массовые @-упоминания, ДР коллегам) ставят один
   *  `now()` на всю пачку, поэтому курсора только по created_at
   *  недостаточно: при попадании границы страницы внутрь такой пачки
   *  часть строк навсегда выпадала из подгрузки. */
  beforeId?: string;
  /** Page size. Default 50. */
  limit?: number;
}

export async function getNotifications(
  args: GetNotificationsArgs = {},
): Promise<Notification[]> {
  const { scope = "active", before, beforeId, limit = 50 } = args;
  // Пользователь — из кэша запроса: страница «Уведомления» зовёт это на
  // сервере рядом с раскладкой, второй поход в Auth не нужен.
  const [supabase, user, workstation] = await Promise.all([
    createClient(),
    getCachedUser(),
    getCachedStationBrowserWorkstation(),
  ]);
  if (!user) return [];

  let query = supabase
    .from("notifications")
    .select(
      "id, type, category, title, body, link, read, archived_at, actor_user_id, entity_type, entity_id, payload, created_at",
    )
    .eq("user_id", user.id)
    // Стабильный композитный порядок: created_at desc, затем id desc как
    // детерминированный тай-брейкер (uuid-порядок произвольный, но
    // постоянный — этого достаточно для keyset-пагинации).
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit);

  // Рабочая станция — общий компьютер: только уведомления о гостях.
  if (workstation) query = query.like("type", `${STATION_NOTIFICATION_PREFIX}%`);

  if (scope === "active") {
    query = query.is("archived_at", null);
  } else {
    query = query.not("archived_at", "is", null);
  }

  // Композитный keyset-курсор (created_at, id): строки строго «старее»
  // границы. timestamp в двойных кавычках — содержит спецсимволы (+, :, .).
  if (before && beforeId) {
    query = query.or(
      `created_at.lt."${before}",and(created_at.eq."${before}",id.lt."${beforeId}")`,
    );
  } else if (before) {
    query = query.lt("created_at", before);
  }

  const { data, error } = await query;
  if (error) console.error("[notifications] getNotifications failed:", error.message);
  // Cast — DB returns category/payload as non-strict types (default = '{}'::jsonb).
  return (data ?? []) as unknown as Notification[];
}

export async function markNotificationRead(id: string): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase
    .from("notifications")
    .update({ read: true })
    .eq("id", id);
  if (error) console.error("[notifications] markNotificationRead failed:", error.message);
}

export async function markAllNotificationsRead(): Promise<void> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return;
  let query = supabase
    .from("notifications")
    .update({ read: true })
    .eq("user_id", user.id)
    .eq("read", false);
  // На станции видны только уведомления о гостях — прочитанными делаем их же.
  if (await getCachedStationBrowserWorkstation()) query = query.like("type", `${STATION_NOTIFICATION_PREFIX}%`);
  const { error } = await query;
  if (error) console.error("[notifications] markAllNotificationsRead failed:", error.message);
}

/** Архивирует одиночное уведомление. RLS пускает UPDATE только на
 *  свои rows (user_id = auth.uid()). */
export async function archiveNotification(id: string): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase
    .from("notifications")
    .update({ archived_at: new Date().toISOString() })
    .eq("id", id);
  if (error) console.error("[notifications] archiveNotification failed:", error.message);
}

/** Восстанавливает из архива (юзер может ошибочно архивировать). */
export async function unarchiveNotification(id: string): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase
    .from("notifications")
    .update({ archived_at: null })
    .eq("id", id);
  if (error) console.error("[notifications] unarchiveNotification failed:", error.message);
}

/** Стопка однотипных уведомлений («13 новых анкет»): одна команда на
 *  все её записи. RLS пускает UPDATE только на свои строки. */
/** id в `.in(...)` уходят в URL запроса — режем пачками (CLAUDE.md, PostgREST). */
const STACK_IDS_CHUNK = 100;
/**
 * Предел на вызов: колокольчик грузит уведомления страницами по 50, стопка
 * столько не наберёт. Больше — отказ целиком, а не тихая обрезка: иначе
 * часть стопки осталась бы непрочитанной без объяснения.
 */
const STACK_IDS_MAX = 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function stackIdChunks(ids: unknown): string[][] {
  if (!Array.isArray(ids)) return [];
  const unique = [...new Set(ids)];
  if (unique.length > STACK_IDS_MAX || !unique.every((id) => typeof id === "string" && UUID_RE.test(id))) {
    console.error("[notifications] rejected stack ids:", unique.length);
    return [];
  }
  return chunk(unique as string[], STACK_IDS_CHUNK);
}

export async function markNotificationsRead(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const supabase = await createClient();
  for (const part of stackIdChunks(ids)) {
    const { error } = await supabase
      .from("notifications")
      .update({ read: true })
      .in("id", part)
      .eq("read", false);
    if (error) console.error("[notifications] markNotificationsRead failed:", error.message);
  }
}

export async function archiveNotifications(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const supabase = await createClient();
  const archivedAt = new Date().toISOString();
  for (const part of stackIdChunks(ids)) {
    const { error } = await supabase
      .from("notifications")
      .update({ archived_at: archivedAt })
      .in("id", part)
      .is("archived_at", null);
    if (error) console.error("[notifications] archiveNotifications failed:", error.message);
  }
}

export async function unarchiveNotifications(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const supabase = await createClient();
  for (const part of stackIdChunks(ids)) {
    const { error } = await supabase
      .from("notifications")
      .update({ archived_at: null })
      .in("id", part);
    if (error) console.error("[notifications] unarchiveNotifications failed:", error.message);
  }
}

/** Bulk-архивация всех прочитанных active rows юзера. Используется
 *  кнопкой «Архивировать прочитанные» в footer'е bell'а. */
export async function archiveAllRead(): Promise<void> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return;
  let query = supabase
    .from("notifications")
    .update({ archived_at: new Date().toISOString() })
    .eq("user_id", user.id)
    .eq("read", true)
    .is("archived_at", null);
  // На станции видны только уведомления о гостях — в архив уходят они же.
  if (await getCachedStationBrowserWorkstation()) query = query.like("type", `${STATION_NOTIFICATION_PREFIX}%`);
  const { error } = await query;
  if (error) console.error("[notifications] archiveAllRead failed:", error.message);
}

export interface NotificationActor {
  id: string;
  full_name: string;
  avatar_url: string | null;
}

/** Batch-fetch профилей actor'ов для bell-render'а. Принимает
 *  список user_id'ов из `notifications.actor_user_id` → возвращает
 *  массив { id, full_name, avatar_url }.
 *
 *  Использует RPC `kb_resolve_users_by_ids` (миграция 101) — точечный
 *  account-scoped fetch без 25-лимита из `kb_list_account_members`.
 *  Без этого в аккаунтах с >25 active members часть actor'ов
 *  silently не возвращалась → bell рендерил «без actor'а». */
export async function getNotificationActors(
  userIds: string[],
): Promise<NotificationActor[]> {
  if (userIds.length === 0) return [];
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("kb_resolve_users_by_ids", {
    p_user_ids: userIds,
  });
  if (error) {
    console.error("[notifications] getNotificationActors RPC failed:", error.message);
    return [];
  }
  return (data ?? []).map((m) => {
    const parts = [m.first_name, m.last_name].filter(Boolean) as string[];
    return {
      id: m.id,
      full_name: parts.length > 0 ? parts.join(" ") : "Без имени",
      avatar_url: m.avatar_url,
    };
  });
}
