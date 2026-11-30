"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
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

/** Закончить работу на станции: закрыть вход и вернуть на экран станции. */
export async function endWork(): Promise<ActionResult<void>> {
  const result = await actionResult(async () => {
    const closed = await closeStationSession("manual");
    if (!closed.ok) throw new Error(closed.error);
  }, "Не удалось завершить работу");
  if (!result.ok) return result;
  redirect("/workstation");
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

/** Забыть ключ станции в этом браузере (станция отключена или ключ не узнан). */
export async function dropStationKey(): Promise<void> {
  const store = await cookies();
  store.delete(WS_KEY_COOKIE);
  store.delete(WS_REQUEST_COOKIE);
}
