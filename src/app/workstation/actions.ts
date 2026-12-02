"use server";

import { cookies } from "next/headers";
import { actionResult, type ActionResult } from "@/lib/actions/result";
import { personInitials } from "@/lib/format/initials";
import { avatarImageUrl } from "@/lib/people/avatar-thumb";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { checkInClock, type CheckInResult } from "@/lib/workstation/check-in-text";
import { WS_KEY_COOKIE } from "@/lib/workstation/key";
import {
  checkInByPin,
  checkInSelf,
  closeStationSession,
  openPinSession,
  readStation,
} from "@/lib/workstation/session";
import { stationDay } from "@/lib/workstation/station-day";

/** Кого приветствовать после входа по ПИНу. */
export type StationPerson = {
  firstName: string;
  initials: string;
  /** Фото для круга 112px (копия 256px через оптимизатор) или `null`. */
  avatarUrl: string | null;
  gender: "male" | "female" | null;
  /**
   * Праздник: сегодня день рождения (рабочая дата заведения) и его ещё не поздравляли —
   * поздравление, конфетти и фанфары; повторный вход в тот же день — обычное приветствие.
   */
  birthday: boolean;
  /** «Звук при отметке прихода» заведения (478): фанфары в день рождения — только при нём. */
  sound: boolean;
};

/** Итог ПИНа на экране входа: вошли в станцию или только отметили приход (доступа к станции нет). */
export type StationLogin =
  | { kind: "login"; person: StationPerson }
  | { kind: "checkedIn"; result: CheckInResult & { sound: boolean } };

/**
 * Вход в работу по ПИНу. Возвращает, кого приветствовать (имя, инициалы,
 * фото, пол для фразы); после приветствия клиент сам переходит на «Главную».
 * Заодно отмечает приход вошедшего, если сегодня у него смена (сбой отметки
 * вход не отменяет).
 */
export async function loginWithPin(pin: string): Promise<ActionResult<StationLogin>> {
  return actionResult(async () => {
    if (!/^\d{4}$/.test(pin)) throw new Error("ПИН — четыре цифры");
    const result = await openPinSession(pin);
    if (!result.ok) {
      // Станция этому человеку не нужна (официант без доступа и т.п.): в станцию не пускаем,
      // но приход отмечаем — до прихода управляющего отметиться иначе нечем.
      if (result.noAccess) return { kind: "checkedIn" as const, result: await markCheckIn(pin) };
      throw new Error(result.error);
    }
    const [person, self] = await Promise.all([readStationPerson(result.userId), checkInSelf(result.userId)]);
    return { kind: "login" as const, person: { ...person, birthday: self.birthday, sound: self.sound } };
  }, "Не удалось войти по ПИНу");
}

/**
 * «Отметить приход» на станции по ПИНу сотрудника. Того, кто работает за
 * станцией, не меняет. Время — по часам заведения станции.
 */
export async function checkInWithPin(pin: string): Promise<ActionResult<CheckInResult & { sound: boolean }>> {
  return actionResult(async () => {
    if (!/^\d{4}$/.test(pin)) throw new Error("ПИН — четыре цифры");
    return markCheckIn(pin);
  }, "Не удалось отметить приход");
}

/** Отметка прихода по ПИНу и данные для приветствия; отказ базы — исключением с её текстом. */
async function markCheckIn(pin: string): Promise<CheckInResult & { sound: boolean }> {
  // Настройка звука читается параллельно с отметкой и ничего не ждёт.
  const [result, sound] = await Promise.all([checkInByPin(pin), readCheckInSound()]);
  if (!result.ok) throw new Error(result.error);
  const { mark } = result;
  // Пояс отдаёт сама отметка; запасной путь — пояс станции из её сессии.
  const timezone = mark.timezone ?? (await stationDay()).timezone;
  const shift =
    mark.shiftStartsAt && mark.shiftEndsAt
      ? {
          start: checkInClock(mark.shiftStartsAt, timezone),
          end: checkInClock(mark.shiftEndsAt, timezone),
          role: mark.roleName,
          // Повторный ПИН после конца смены — «уже отметился сегодня», а не «на смене».
          ended: Date.parse(mark.shiftEndsAt) <= Date.now(),
        }
      : null;
  return {
    status: mark.status,
    time: checkInClock(mark.markedAt, timezone),
    name: mark.name,
    gender: mark.gender === "male" || mark.gender === "female" ? mark.gender : null,
    initials: personInitials(mark.fullName || mark.name),
    avatarUrl: mark.avatarUrl ? avatarImageUrl(mark.avatarUrl, 256) : null,
    shift,
    lateMinutes: shift ? mark.lateMinutes : null,
    birthday: mark.birthday,
    sound,
  };
}

/**
 * «Звук при отметке прихода» заведения станции (миграция 478). Звук — украшение:
 * сбой чтения отметку не отменяет, а звук остаётся по умолчанию включённым.
 */
async function readCheckInSound(): Promise<boolean> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("station_check_in_sound");
    if (error) throw error;
    return data !== false;
  } catch (error) {
    console.error("checkInWithPin: настройка звука не прочитана", error instanceof Error ? error.message : error);
    return true;
  }
}

/**
 * Имя, фото и пол вошедшего — admin-клиентом по его id (у `profiles` чтение
 * по списку колонок). Вход уже открыт, поэтому сбой чтения его не отменяет:
 * приветствие обойдётся без имени.
 */
async function readStationPerson(userId: string): Promise<Omit<StationPerson, "birthday" | "sound">> {
  try {
    const { data, error } = await createAdminClient()
      .from("profiles")
      .select("first_name, last_name, avatar_url, photo_url, gender")
      .eq("id", userId)
      .maybeSingle();
    if (error) throw error;
    const firstName = data?.first_name?.trim() ?? "";
    const photo = data?.avatar_url ?? data?.photo_url ?? null;
    return {
      firstName,
      initials: personInitials([firstName, data?.last_name ?? ""].join(" ")),
      avatarUrl: photo ? avatarImageUrl(photo, 256) : null,
      gender: data?.gender === "male" || data?.gender === "female" ? data.gender : null,
    };
  } catch (error) {
    console.error("loginWithPin: профиль не прочитан", error instanceof Error ? error.message : error);
    return { firstName: "", initials: "?", avatarUrl: null, gender: null };
  }
}

/**
 * Закончить работу на станции: закрыть вход и вернуть на экран станции.
 *
 * Возвращает адрес, клиент уходит на него полной перезагрузкой (сбросить
 * Router Cache прошлого входа). Уходим всегда: `closeStationSession("manual")`
 * выходит из браузера и тогда, когда база не закрыла запись, — «Попробуйте
 * ещё раз» ничего бы не дало, а незакрытую запись потом закроет touch.
 */
export async function endWork(): Promise<{ next: "/workstation" }> {
  const closed = await closeStationSession("manual");
  if (!closed.ok) console.error("endWork: вход станции не закрыт в базе", closed.error);
  return { next: "/workstation" };
}

/**
 * Вход, оставшийся в браузере станции без входа станции (день закончился или
 * сбой между проверкой токена и записью входа): закрываем его, чтобы станция
 * не работала как обычный вход. Без ключа станции ничего не делает — чужой
 * обычный вход не трогаем.
 */
export async function endStaleSession(): Promise<ActionResult<void>> {
  return actionResult(async () => {
    if (!(await readStation())) return;
    const closed = await closeStationSession("day_end");
    if (!closed.ok) throw new Error(closed.error);
  }, "Не удалось завершить прежний вход");
}

/**
 * Забыть ключ станции в этом браузере (станция отключена или ключ не узнан).
 * Вход, ещё открытый в браузере, закрываем до того, как ключ пропадёт: иначе
 * после новой регистрации он остался бы входом станции без её ключа, и
 * dashboard-layout принял бы его за унесённый и заблокировал бы станцию.
 */
export async function dropStationKey(): Promise<void> {
  await closeStationSession("manual");
  const store = await cookies();
  store.delete(WS_KEY_COOKIE);
}
