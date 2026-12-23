import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { cookies } from "next/headers";
import { cache } from "react";
import type { Database } from "@/types/database";
import { readAccess } from "./access";
import { internalGlobalOptions } from "./internal-url";
import { WS_KEY_COOKIE } from "@/lib/workstation/cookie-names";

export async function createClient() {
  const cookieStore = await cookies();

  return createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      // Сетевой путь — по внутренней сети, адрес клиента остаётся публичным
      // (иначе поедут подписанные ссылки на файлы). См. internal-url.ts.
      global: internalGlobalOptions(),
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet: { name: string; value: string; options?: CookieOptions }[]) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {
            // Called from Server Component — можно игнорировать
          }
        },
      },
    }
  );
}

/**
 * Per-request cached auth user — Supabase Auth API вызывается ровно один раз
 * на весь RSC-дерево (layout + все дочерние страницы).
 * Возвращает null если не авторизован или при ошибке.
 */
export const getCachedUser = cache(async () => {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user;
});

/**
 * Per-request cached active account ID — RPC вызывается ровно один раз
 * на весь RSC-дерево. Layout + дочерние страницы получают одно и то же значение
 * без повторного DB-хита.
 */
export const getCachedActiveAccountId = cache(async () => {
  const supabase = await createClient();
  return (await readAccess(() => supabase.rpc("get_active_account_id"))) as string | null;
});

/**
 * Активное заведение пользователя (RPC get_active_venue_id) — один раз на
 * RSC-дерево. Нужен страницам, которые запускают запросы по заведению
 * параллельно с основной загрузкой.
 */
export const getCachedActiveVenueId = cache(async () => {
  const supabase = await createClient();
  const data = await readAccess(() => supabase.rpc("get_active_venue_id"));
  return typeof data === "string" ? data : null;
});

/**
 * Per-request cached permission list — list_my_permissions RPC вызывается
 * ровно один раз на весь RSC-дерево. База не ответила и после повтора —
 * исключение (экран «Нет связи с сервером»), а не пустой список: пустой
 * значит «прав нет», и владелец видел бы «Нет доступа».
 */
export const getCachedPermissions = cache(async () => {
  const supabase = await createClient();
  return ((await readAccess(() => supabase.rpc("list_my_permissions", {}))) as string[] | null) ?? [];
});

/**
 * Проверка одного права — единственный способ, которым это стоит делать.
 *
 * Прямой `rpc("has_permission")` — это отдельный HTTP-запрос к PostgREST и
 * отдельное соединение пула на каждое право. Замер на проде: один вызов
 * `has_permission` стоит 0,69 мс работы базы, а `list_my_permissions`, который
 * отдаёт **весь** набор прав, — 0,78 мс. То есть узнать всё разом стоит
 * столько же, сколько спросить про одно, и `cache()` делает это один раз на
 * весь запрос, сколько бы прав ни проверяли layout и страницы вместе.
 *
 * Семантика прежняя: `list_my_permissions` и `has_permission` резолвятся по
 * одному и тому же активному заведению. Проверка здесь — гейт для UI и ранних
 * редиректов; доступ к данным по-прежнему принуждает RLS.
 */
export const getCachedPermissionChecker = cache(async () => {
  const codes = new Set(await getCachedPermissions());
  return (code: string) => codes.has(code);
});

/** Вход рабочей станции: где и кто работает (RPC `workstation_context`). */
export type WorkstationContext = {
  stationId: string;
  stationName: string;
  venueId: string;
  venueName: string;
  userName: string;
};

/**
 * Состояние входа станции на этот запрос — один раз на RSC-дерево.
 * `error` — RPC не ответил: решения по нему не принимаем (ни выхода, ни
 * блокировки), иначе временный сбой закрыл бы исправный вход станции.
 */
export const getCachedWorkstationState = cache(
  async (): Promise<
    { kind: "station"; context: WorkstationContext } | { kind: "none" } | { kind: "error" }
  > => {
    try {
      const supabase = await createClient();
      const { data, error } = await supabase.rpc("workstation_context");
      if (error) return { kind: "error" };
      if (data === null) return { kind: "none" };
      const context = parseWorkstationContext(data);
      return context ? { kind: "station", context } : { kind: "error" };
    } catch {
      return { kind: "error" };
    }
  },
);

/** Вход станции или `null` — обычный вход (или проверить не удалось). */
export const getCachedWorkstation = cache(async (): Promise<WorkstationContext | null> => {
  const state = await getCachedWorkstationState();
  return state.kind === "station" ? state.context : null;
});

/**
 * Вход станции — только для браузера с ключом станции (cookie `ws_key`).
 * Обычный браузер вход станции открыть не может (layout и middleware уводят
 * такой вход), поэтому без cookie сразу `null` — без запроса к базе.
 * Для частых путей (уведомления, палитра), где лишний RPC у всех дорог.
 */
export const getCachedStationBrowserWorkstation = cache(
  async (): Promise<WorkstationContext | null> => {
    if (!(await cookies()).has(WS_KEY_COOKIE)) return null;
    return getCachedWorkstation();
  },
);

function parseWorkstationContext(data: unknown): WorkstationContext | null {
  if (!data || typeof data !== "object") return null;
  const row = data as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  if (!text(row.stationId) || !text(row.venueId)) return null;
  return {
    stationId: text(row.stationId),
    stationName: text(row.stationName),
    venueId: text(row.venueId),
    venueName: text(row.venueName),
    userName: text(row.userName),
  };
}
