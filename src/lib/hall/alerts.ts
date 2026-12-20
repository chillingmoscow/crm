/**
 * Напоминание рабочей станции из «Резервов» (`public.crm_hall_alerts`, миграция 485):
 * «Кальян к приходу» — за 15 минут до начала резерва (созданный позже — сразу), пока гость не
 * пришёл; закрывается «Передал(а)». Когда пора, решает база; здесь — разбор ответа и текст
 * плашки. Подсказки о кассе («это резерв?», «стол рассчитан») отменены: касса ведёт столы сама (512).
 */

import { hookahMixText } from "./hookah.ts";

export type HookahAlert = {
  reservationId: string;
  /** Начало резерва по времени заведения, `HH:MM`. */
  time: string;
  /** Полное имя гостя; `null` — гость без имени или без карточки. */
  guest: string | null;
  /** Номера текущих столов резерва. */
  tables: string[];
  /** «Что приготовить»; `null` — старый резерв «на выбор мастера». */
  mix: string | null;
};

export type HallAlerts = { hookah: HookahAlert[] };

const EMPTY: HallAlerts = { hookah: [] };

function obj(x: unknown): Record<string, unknown> | null {
  return x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
}
function str(x: unknown): string | null {
  return typeof x === "string" ? x : null;
}
function strings(x: unknown): string[] {
  return Array.isArray(x) ? x.filter((v): v is string => typeof v === "string") : [];
}
function list(x: unknown): Record<string, unknown>[] {
  return Array.isArray(x) ? x.map(obj).filter((v): v is Record<string, unknown> => v !== null) : [];
}

/** Ответ `crm_hall_alerts`; неполные записи отбрасываются, чужие поля не проходят. */
export function parseHallAlerts(raw: unknown): HallAlerts {
  const o = obj(raw);
  if (!o) return EMPTY;
  const hookah: HookahAlert[] = [];
  for (const a of list(o.hookah)) {
    const reservationId = str(a.reservationId);
    const time = str(a.time);
    if (!reservationId || !time) continue;
    hookah.push({ reservationId, time, guest: str(a.guest), tables: strings(a.tables), mix: str(a.mix) });
  }
  return { hookah };
}

/**
 * Плашка «Кальян к приходу» — подписанными строками, по одной на строку (не через « · »):
 * Стол — 11; Гость — полное имя; Время — 22:25; Что приготовить — … (старые резервы без него —
 * «На выбор мастера»). Без столов строки стола нет.
 */
export function hookahAlertItems(a: Pick<HookahAlert, "time" | "guest" | "tables" | "mix">): { label: string; value: string }[] {
  const items: { label: string; value: string }[] = [];
  if (a.tables.length) items.push({ label: a.tables.length > 1 ? "Столы" : "Стол", value: a.tables.join(", ") });
  items.push({ label: "Гость", value: a.guest?.trim() || "Без имени" });
  items.push({ label: "Время", value: a.time });
  items.push({ label: "Что приготовить", value: hookahMixText(a.mix) });
  return items;
}

/** Ключ напоминания. */
export function hallAlertKey(reservationId: string): string {
  return `hookah:${reservationId}`;
}

/**
 * Скрыть напоминания, отмеченные на этой станции, пока запись идёт: свежий ответ, прочитанный
 * до записи, не должен вернуть плашку. Без скрытых — тот же объект.
 */
export function hideAcked(alerts: HallAlerts, hidden: ReadonlySet<string>): HallAlerts {
  if (hidden.size === 0) return alerts;
  return { hookah: alerts.hookah.filter((a) => !hidden.has(hallAlertKey(a.reservationId))) };
}
