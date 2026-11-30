"use server";

import { cookies } from "next/headers";
import { actionResult, type ActionResult } from "@/lib/actions/result";
import { WS_KEY_COOKIE, WS_REQUEST_COOKIE } from "@/lib/workstation/key";
import { closeStationSession, openPinSession, readStation } from "@/lib/workstation/session";

/** Вход в работу по ПИНу. После успеха клиент сам переходит в «Зал». */
export async function loginWithPin(pin: string): Promise<ActionResult<void>> {
  return actionResult(async () => {
    if (!/^\d{4,8}$/.test(pin)) throw new Error("ПИН — от 4 до 8 цифр");
    const result = await openPinSession(pin);
    if (!result.ok) throw new Error(result.error);
  }, "Не удалось войти по ПИНу");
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
  store.delete(WS_REQUEST_COOKIE);
}
