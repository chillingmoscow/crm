import "server-only";
import { AuthInvalidJwtError, isAuthApiError, isAuthSessionMissingError } from "@supabase/supabase-js";
import { cookies, headers } from "next/headers";
import { errorText } from "@/lib/actions/error-text";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import {
  WS_KEY_COOKIE,
  formatStationCookie,
  hashSecret,
  newSecret,
  parseStationCookie,
  sessionIdFromAccessToken,
  stationCookieOptions,
} from "./key";
import { birthdayNow } from "./birthday";
import { clientIp } from "./ip";

export { clientIp };

/**
 * Серверная часть рабочей станции: ключ в cookie, вход по ПИНу, выход.
 *
 * Все функции, которые пишут cookie (`touchStation`, `openPinSession`,
 * `closeStationSession`), вызываются только из route handler или server
 * action — в Server Component `cookies()` только для чтения.
 */

export type WorkstationTouch = {
  status: "ok" | "rotate" | "unknown" | "blocked" | "revoked";
  venueId?: string;
  accountId?: string;
  name?: string;
};

export type StationCloseReason = "manual" | "day_end" | "foreign_browser";

const TOUCH_STATUSES = new Set<WorkstationTouch["status"]>([
  "ok",
  "rotate",
  "unknown",
  "blocked",
  "revoked",
]);

/** Ключ станции из cookie этого браузера или `null`, если его нет или он битый. */
export async function readStation(): Promise<{ stationId: string; secret: string } | null> {
  const store = await cookies();
  return parseStationCookie(store.get(WS_KEY_COOKIE)?.value);
}

/**
 * Проверяет ключ станции в базе и обновляет cookie.
 *
 * `rotate: true` предлагает базе новый ключ — она меняет его не чаще раза в
 * 15 минут и сразу после входа по ПИНу. Менять ключ можно только из явных
 * точек (вход по ПИНу, страница станции, сигнал присутствия): параллельные
 * запросы со сменой ключа выглядели бы для базы как копия ключа.
 *
 * Cookie пишется только при `rotate` — с новым сроком 400 дней. Отдельно её
 * не продлеваем: пока станцией пользуются, ключ меняется не реже раза в
 * 15 минут, и это и есть «продлевается при использовании». Продление на `ok`
 * опасно: в первые 30 с после смены база отвечает `ok` и на прежний ключ, и
 * запоздавший ответ вернул бы в браузер старый ключ — станция заблокировала
 * бы сама себя как копию.
 *
 * `ok` от базы не значит, что вход пользователя жив: пропавший вход база
 * закрывает молча и отвечает `ok` по ключу. Вход проверяют отдельно.
 */
export async function touchStation(opts: {
  sessionId: string | null;
  rotate?: boolean;
}): Promise<WorkstationTouch> {
  const station = await readStation();
  if (!station) return { status: "unknown" };

  const nextSecret = opts.rotate ? newSecret() : null;
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("workstation_touch", {
    p_station: station.stationId,
    p_key_hash: hashSecret(station.secret),
    p_new_key_hash: nextSecret ? hashSecret(nextSecret) : null,
    p_ip: clientIp(await headers()),
    p_session: opts.sessionId,
  });
  if (error) throw new Error(errorText(error, "Не удалось проверить рабочую станцию"));

  const touch = parseTouch(data);
  if (touch.status === "rotate" && nextSecret) {
    const store = await cookies();
    store.set(WS_KEY_COOKIE, formatStationCookie(station.stationId, nextSecret), stationCookieOptions());
  }
  return touch;
}

function parseTouch(data: unknown): WorkstationTouch {
  const row = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const status = TOUCH_STATUSES.has(row.status as WorkstationTouch["status"])
    ? (row.status as WorkstationTouch["status"])
    : "unknown";
  const text = (v: unknown) => (typeof v === "string" ? v : undefined);
  return {
    status,
    venueId: text(row.venueId),
    accountId: text(row.accountId),
    name: text(row.name),
  };
}

/**
 * Вход в работу по ПИНу: открывает обычную сессию Supabase от имени
 * сотрудника в этом браузере и записывает её как сессию станции.
 *
 * Письмо не уходит: `generateLink` только выпускает токен, его тут же
 * предъявляет `verifyOtp`, который и ставит `sb-*` cookie.
 */
export async function openPinSession(
  pin: string,
): Promise<{ ok: true; userId: string } | { ok: false; error: string; noAccess?: boolean }> {
  const station = await readStation();
  if (!station) return { ok: false, error: "Станция не узнана" };

  const admin = createAdminClient();
  const { data: login, error: loginError } = await admin.rpc("workstation_pin_login", {
    p_station: station.stationId,
    p_key_hash: hashSecret(station.secret),
    p_pin: pin,
    p_ip: clientIp(await headers()),
  });
  if (loginError) return { ok: false, error: errorText(loginError, "Не удалось войти по ПИНу") };

  const row = (login && typeof login === "object" ? login : {}) as Record<string, unknown>;
  if (typeof row.error === "string") return { ok: false, error: row.error };
  // ПИН верный, но станция этому человеку не нужна для работы (494): входа нет, отметка прихода есть.
  if (row.noAccess === true) return { ok: false, error: "Рабочая станция нужна только для работы в зале", noAccess: true };
  const userId = typeof row.userId === "string" ? row.userId : null;
  const email = typeof row.email === "string" ? row.email : null;
  if (!userId || !email) return { ok: false, error: "Не удалось войти по ПИНу" };

  const { data: link, error: linkError } = await admin.auth.admin.generateLink({
    type: "magiclink",
    email,
  });
  const tokenHash = link?.properties?.hashed_token;
  if (linkError || !tokenHash) {
    return { ok: false, error: errorText(linkError, "Не удалось войти по ПИНу") };
  }

  const supabase = await createClient();
  // Прежний вход в этом браузере закрываем, а не бросаем: verifyOtp только
  // перезапишет cookie, а строка в auth.sessions осталась бы жить. Если это
  // открытый вход этой станции, сначала закрываем его в базе («replaced», с
  // записью в журнал): иначе, сорвись вход ниже, запись висела бы открытой до
  // touch и закрылась бы как пропавшая. Обычный вход и вход другой станции
  // база не трогает — их закрывает только локальный выход.
  const previous = await currentSessionId(supabase);
  if (previous) {
    try {
      const { error } = await admin.rpc("workstation_session_close", {
        p_session: previous,
        p_reason: "replaced",
        p_station: station.stationId,
      });
      if (error) console.error("workstation_session_close (прежний вход)", error.code, error.message);
    } catch (error) {
      console.error("workstation_session_close (прежний вход)", error instanceof Error ? error.message : error);
    }
    await signOutHere(supabase);
  }

  let accessToken: string | null = null;
  try {
    const { data: verified, error: verifyError } = await supabase.auth.verifyOtp({
      type: "magiclink",
      token_hash: tokenHash,
    });
    if (verifyError) return { ok: false, error: errorText(verifyError, "Не удалось войти по ПИНу") };
    accessToken = verified.session?.access_token ?? null;
  } catch (error) {
    // Сетевой сбой до GoTrue приходит исключением, а не { error }.
    return { ok: false, error: errorText(error, "Не удалось войти по ПИНу") };
  }

  const sessionId = accessToken ? sessionIdFromAccessToken(accessToken) : null;
  if (!sessionId) {
    await signOutHere(supabase);
    return { ok: false, error: "Не удалось войти по ПИНу" };
  }

  const { error: openError } = await admin.rpc("workstation_session_open", {
    p_station: station.stationId,
    p_user: userId,
    p_session: sessionId,
  });
  if (openError) {
    // Вход GoTrue уже открыт, но станция его не приняла — гасим его.
    await signOutHere(supabase);
    return { ok: false, error: errorText(openError, "Не удалось войти по ПИНу") };
  }

  // session_open сбросил время смены ключа: этот touch сменит ключ сразу.
  // Исключение — первые 30 с после предыдущей смены: если браузер ещё шлёт
  // прежний ключ, база отвечает `ok` без смены (иначе приняла бы запросы,
  // ушедшие до смены, за копию). Это нормально: ключ сменит следующий touch.
  let touch: WorkstationTouch;
  try {
    touch = await touchStation({ sessionId, rotate: true });
  } catch (error) {
    await closeOpenedSession(supabase, sessionId);
    return { ok: false, error: errorText(error, "Не удалось войти по ПИНу") };
  }
  if (touch.status !== "ok" && touch.status !== "rotate") {
    await closeOpenedSession(supabase, sessionId);
    return {
      ok: false,
      error: touch.status === "blocked" ? "Станция заблокирована" : "Станция не узнана",
    };
  }
  return { ok: true, userId };
}

const CLOSE_RETRY = "Не удалось завершить работу. Попробуйте ещё раз";

/**
 * Закрыть вход станции в этом браузере. `foreign_browser` — вход станции
 * пришёл не с ключом станции: база закрывает его и блокирует станцию.
 *
 * Сначала база, потом `signOut`: иначе touch увидел бы пропавший вход раньше,
 * чем его закроют с нужной причиной.
 *
 * Для `foreign_browser` закрывается «в отказ»: без отметки в базе локально не
 * выходим, иначе станция не заблокируется. Для остальных причин локальный
 * выход делается всегда: незакрытый вход на общем компьютере хуже строки в
 * базе, которую touch потом закроет как `session_lost`. Если база не закрыла
 * вход, возвращается `{ ok: false }`, чтобы интерфейс мог об этом сказать.
 * Исключений не бросает.
 */
export async function closeStationSession(
  reason: StationCloseReason,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const foreign = reason === "foreign_browser";
  let supabase: Awaited<ReturnType<typeof createClient>> | null = null;
  let result: { ok: true } | { ok: false; error: string } = { ok: false, error: CLOSE_RETRY };
  try {
    supabase = await createClient();
    const current = await verifiedSessionId(supabase);
    if (current.kind === "none") {
      // Входа нет — закрывать в базе нечего. Но «чужой браузер» без пометки
      // в базе не отпускаем: станция должна заблокироваться.
      result = foreign ? { ok: false, error: CLOSE_RETRY } : { ok: true };
    } else if (current.kind === "session") {
      const admin = createAdminClient();
      if (foreign) {
        const { error } = await admin.rpc("workstation_flag_foreign", { p_session: current.sessionId });
        result = error ? { ok: false, error: errorText(error, CLOSE_RETRY) } : { ok: true };
      } else {
        // Локальный выход будет в любом случае, поэтому закрыть запись в базе
        // пробуем дважды: после выхода session_id из cookie уже не достать.
        result = await closeInDb(admin, current.sessionId, reason);
        if (!result.ok) result = await closeInDb(admin, current.sessionId, reason);
      }
    }
  } catch (error) {
    console.error("closeStationSession", error instanceof Error ? error.message : error);
    result = { ok: false, error: CLOSE_RETRY };
  }
  // foreign_browser выходит только после успешной отметки в базе.
  if (supabase && (!foreign || result.ok)) await signOutHere(supabase);
  return result;
}

async function closeInDb(
  admin: ReturnType<typeof createAdminClient>,
  sessionId: string,
  reason: StationCloseReason,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const { error } = await admin.rpc("workstation_session_close", { p_session: sessionId, p_reason: reason });
    return error ? { ok: false, error: errorText(error, CLOSE_RETRY) } : { ok: true };
  } catch (error) {
    console.error("workstation_session_close", error instanceof Error ? error.message : error);
    return { ok: false, error: CLOSE_RETRY };
  }
}

/** session_id текущего входа станции по проверенному токену; `null`, если входа нет или проверить не удалось. */
export async function currentStationSessionId(): Promise<string | null> {
  try {
    return await currentSessionId(await createClient());
  } catch {
    return null;
  }
}

/**
 * session_id текущего входа по проверенному токену. getClaims проверяет токен
 * у GoTrue, а не верит cookie на слово: по session_id из подделанного токена
 * закрылся бы чужой вход.
 *
 * `none` — только точный ответ «действующего входа нет»: сессии в cookie нет,
 * токен битый (`AuthInvalidJwtError`), GoTrue отверг токен или сессию
 * (400 с кодом отказа refresh-токена или сессии; 401/403/404 — так же трактует сам
 * `signOut`). Всё прочее (сеть, 5xx, прочие 400,
 * исключения) — `error`.
 */
async function verifiedSessionId(
  supabase: Awaited<ReturnType<typeof createClient>>,
): Promise<{ kind: "session"; sessionId: string } | { kind: "none" } | { kind: "error" }> {
  try {
    const { data, error } = await supabase.auth.getClaims();
    if (error) return isNoSessionError(error) ? { kind: "none" } : { kind: "error" };
    if (!data) return { kind: "none" };
    const sessionId = sessionIdFromClaims(data.claims);
    return sessionId ? { kind: "session", sessionId } : { kind: "error" };
  } catch (error) {
    return isNoSessionError(error) ? { kind: "none" } : { kind: "error" };
  }
}

/** Коды GoTrue на 400, означающие «этого входа больше нет». Прочие 400 — сбой, а не выход. */
const NO_SESSION_400_CODES = new Set([
  "refresh_token_not_found",
  "refresh_token_already_used",
  "session_not_found",
  "session_expired",
  "bad_jwt",
]);

function isNoSessionError(error: unknown): boolean {
  if (isAuthSessionMissingError(error) || error instanceof AuthInvalidJwtError) return true;
  if (!isAuthApiError(error)) return false;
  // 400 — только отказ в refresh-токене или сессии: входа фактически нет.
  if (error.status === 400) return typeof error.code === "string" && NO_SESSION_400_CODES.has(error.code);
  // 403 сюда попадает и с кодом `user_banned` (сотрудника заблокировали): GoTrue
  // больше не примет этот вход, так что для станции его тоже нет — закрываем.
  return [401, 403, 404].includes(error.status);
}

/** session_id текущего входа по проверенному токену; `null`, если входа нет. */
async function currentSessionId(
  supabase: Awaited<ReturnType<typeof createClient>>,
): Promise<string | null> {
  const current = await verifiedSessionId(supabase);
  return current.kind === "session" ? current.sessionId : null;
}

function sessionIdFromClaims(claims: unknown): string | null {
  if (!claims || typeof claims !== "object") return null;
  const id = (claims as { session_id?: unknown }).session_id;
  return typeof id === "string" && id ? id : null;
}

/** Откат после неудачного шага входа: закрыть только что открытый вход станции. */
async function closeOpenedSession(
  supabase: Awaited<ReturnType<typeof createClient>>,
  sessionId: string,
): Promise<void> {
  try {
    const { error } = await createAdminClient().rpc("workstation_session_close", {
      p_session: sessionId,
      p_reason: "manual",
    });
    if (error) console.error("workstation_session_close (откат входа)", error.code, error.message);
  } catch (error) {
    console.error("workstation_session_close (откат входа)", error instanceof Error ? error.message : error);
  } finally {
    // Вход в этом браузере гасим в любом случае.
    await signOutHere(supabase);
  }
}

/**
 * Выход только в этом браузере (`scope: "local"`): вход того же сотрудника на
 * его телефоне не трогается. Если GoTrue недоступен, `signOut` вернёт ошибку
 * и cookie оставит — тогда снимаем `sb-*` cookie сами, чтобы браузер станции
 * не остался под чужим именем.
 */
async function signOutHere(supabase: Awaited<ReturnType<typeof createClient>>): Promise<void> {
  let failed = false;
  try {
    const { error } = await supabase.auth.signOut({ scope: "local" });
    failed = Boolean(error);
  } catch {
    failed = true;
  }
  if (!failed) return;
  try {
    const store = await cookies();
    for (const c of store.getAll()) {
      if (c.name.startsWith("sb-")) store.delete(c.name);
    }
  } catch (error) {
    // Не из route handler / server action: cookie не записать. Не бросаем.
    console.error("signOutHere: не удалось снять sb-* cookie", error instanceof Error ? error.message : error);
  }
}

export type StationCheckIn = {
  status: "marked" | "already";
  /** Время отметки (ISO). */
  markedAt: string;
  name: string;
  gender: string | null;
  /** Пояс заведения станции — время отметки показывается по нему. */
  timezone: string | null;
  /** Для приветствия (474): имя и фамилия, фото профиля, смена отметки и опоздание. */
  fullName: string;
  avatarUrl: string | null;
  shiftStartsAt: string | null;
  shiftEndsAt: string | null;
  roleName: string | null;
  /** Минуты опоздания по правилу зарплаты (0 — вовремя); `null` — отметка без смены. */
  lateMinutes: number | null;
  /**
   * Праздник сейчас (488): сегодня (рабочая дата заведения) день рождения и это первое
   * поздравление за день — база отмечает его сама, второй раз (здесь или при входе) — `false`.
   * Только признак, без даты.
   */
  birthday: boolean;
};

/**
 * «Отметить приход» по ПИНу на этой станции (ключ — из cookie). Вход того, кто
 * работает за станцией, не трогает: ни сессии, ни cookie, ключ не меняется.
 * Отказ (неверный ПИН, блокировка ввода) — `{ ok: false }` с текстом базы.
 * ПИН никуда не пишется.
 */
export async function checkInByPin(
  pin: string,
): Promise<{ ok: true; mark: StationCheckIn } | { ok: false; error: string }> {
  const station = await readStation();
  if (!station) return { ok: false, error: "Станция не узнана" };
  const { data, error } = await createAdminClient().rpc("workstation_check_in", {
    p_station: station.stationId,
    p_key_hash: hashSecret(station.secret),
    p_pin: pin,
    p_ip: clientIp(await headers()),
  });
  if (error) return { ok: false, error: errorText(error, "Не удалось отметить приход") };
  const row = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  if (typeof row.error === "string") return { ok: false, error: row.error };
  const status = row.status === "marked" || row.status === "already" ? row.status : null;
  const markedAt = typeof row.markedAt === "string" ? row.markedAt : null;
  if (!status || !markedAt) return { ok: false, error: "Не удалось отметить приход" };
  return {
    ok: true,
    mark: {
      status,
      markedAt,
      name: typeof row.name === "string" ? row.name : "",
      gender: typeof row.gender === "string" ? row.gender : null,
      timezone: typeof row.timezone === "string" && row.timezone ? row.timezone : null,
      fullName: typeof row.fullName === "string" ? row.fullName : "",
      avatarUrl: typeof row.avatarUrl === "string" && row.avatarUrl ? row.avatarUrl : null,
      shiftStartsAt: typeof row.shiftStartsAt === "string" ? row.shiftStartsAt : null,
      shiftEndsAt: typeof row.shiftEndsAt === "string" ? row.shiftEndsAt : null,
      roleName: typeof row.roleName === "string" && row.roleName.trim() ? row.roleName.trim() : null,
      lateMinutes: typeof row.lateMinutes === "number" && Number.isFinite(row.lateMinutes) ? Math.max(0, row.lateMinutes) : null,
      birthday: birthdayNow(row),
    },
  };
}

/**
 * Отметка прихода того, кто только что вошёл на станцию своим ПИНом: база
 * отмечает, только если у него сегодня есть неотмеченная смена и его приход
 * считается по станции. Вход от этого не зависит: исключений не бросает,
 * сбой только пишется в лог сервера.
 * Заодно (488) — праздновать ли сейчас день рождения (сегодня день рождения и его ещё не
 * поздравляли ни при входе, ни в «Отметить приход»; только признак) и включён ли в заведении
 * звук при отметке: приветствие входа поздравляет и играет фанфары.
 */
export async function checkInSelf(userId: string): Promise<{ birthday: boolean; sound: boolean }> {
  try {
    const station = await readStation();
    if (!station) return { birthday: false, sound: false };
    const { data, error } = await createAdminClient().rpc("workstation_check_in_self", {
      p_user: userId,
      p_station: station.stationId,
    });
    if (error) {
      console.error("workstation_check_in_self", error.code, error.message);
      return { birthday: false, sound: false };
    }
    const row = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
    return { birthday: birthdayNow(row), sound: row.sound !== false };
  } catch (error) {
    console.error("workstation_check_in_self", error instanceof Error ? error.message : error);
    return { birthday: false, sound: false };
  }
}
