/**
 * Напоминания рабочей станции из «Резервов» (`public.crm_hall_alerts`, миграция 485):
 * - `hookah` — «Кальян к приходу»: за 15 минут до начала резерва (созданный позже — сразу),
 *   пока гость не пришёл; закрывается «Передал(а)»;
 * - `matches` — «это резерв?» (миграция 487): на столе резерва открылся заказ Quick Resto в окне
 *   [начало − 30 мин, конец резерва), гость ещё не пришёл; «Да, посадить» сажает, «Нет» скрывает.
 * Когда пора, решает база; здесь — разбор ответа и текст плашки.
 */

import { firstWord } from "./guest-name.ts";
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

export type OrderMatchAlert = {
  reservationId: string;
  /** Ревизия резерва — для посадки из подсказки. */
  revision: number;
  /** Заказ Quick Resto (`front.openorders`), ключ «Нет». */
  orderId: number;
  /** Полное имя гостя; `null` — без имени. */
  guest: string | null;
  /** Пол гостя из карточки, если указан, — «пришёл» / «пришла». */
  gender: "male" | "female" | null;
  /** Начало резерва по времени заведения, `HH:MM`. */
  time: string;
  /** Начало резерва (ISO) — опоздание при «Да, посадить». */
  startsAt: string;
  /** Номера текущих столов резерва. */
  tables: string[];
  /** Стол, на котором открыт заказ. */
  tableCode: string;
};

/** «Стол рассчитан» (миграция 510): чеки компании оплачены, стол ещё не закрыт. */
export type PaidAlert = {
  reservationId: string;
  revision: number;
  guest: string | null;
  tables: string[];
};

export type HallAlerts = {
  hookah: HookahAlert[];
  matches: OrderMatchAlert[];
  paid: PaidAlert[];
  /** «Сейчас» базы на момент ответа (ISO) — опоздание считается по нему, не по часам устройства. */
  now: string | null;
};

export type HallAlertKind = "hookah" | "order_match" | "paid";

const EMPTY: HallAlerts = { hookah: [], matches: [], paid: [], now: null };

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
  const matches: OrderMatchAlert[] = [];
  for (const a of list(o.matches)) {
    const reservationId = str(a.reservationId);
    const time = str(a.time);
    const startsAt = str(a.startsAt);
    const tableCode = str(a.tableCode);
    const orderId = typeof a.orderId === "number" && Number.isSafeInteger(a.orderId) ? a.orderId : null;
    const revision = typeof a.revision === "number" && Number.isSafeInteger(a.revision) ? a.revision : null;
    if (!reservationId || !time || !startsAt || !tableCode || orderId === null || revision === null) continue;
    const gender = a.gender === "male" || a.gender === "female" ? a.gender : null;
    matches.push({
      reservationId, revision, orderId, guest: str(a.guest), gender, time, startsAt, tables: strings(a.tables), tableCode,
    });
  }
  const paid: PaidAlert[] = [];
  for (const a of list(o.paid)) {
    const reservationId = str(a.reservationId);
    const revision = typeof a.revision === "number" && Number.isSafeInteger(a.revision) ? a.revision : null;
    if (!reservationId || revision === null) continue;
    paid.push({ reservationId, revision, guest: str(a.guest), tables: strings(a.tables) });
  }
  return { hookah, matches, paid, now: str(o.now) };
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

/**
 * «Похоже, пришёл Алексей (резерв на 15:00, стол 8)?» — стол, где открыт заказ. Пол не указан —
 * «пришёл(а)»; без имени — «пришли гости».
 */
export function orderMatchText(m: Pick<OrderMatchAlert, "guest" | "gender" | "time" | "tableCode">): string {
  const name = firstWord(m.guest);
  const who = !name ? "пришли гости" : `${m.gender === "female" ? "пришла" : m.gender === "male" ? "пришёл" : "пришёл(а)"} ${name}`;
  return `Похоже, ${who} (резерв на ${m.time}, стол ${m.tableCode})?`;
}

/** «Стол 5 рассчитан (Алексей). Закрыть?» — имя различает компании за одним столом. */
export function paidAlertText(a: Pick<PaidAlert, "guest" | "tables">): string {
  const name = firstWord(a.guest);
  const where = a.tables.length > 1 ? `Столы ${a.tables.join(", ")} рассчитаны` : `Стол ${a.tables[0] ?? ""} рассчитан`;
  return `${where}${name ? ` (${name})` : ""}. Закрыть?`;
}

/** Ключ напоминания: вид, резерв и заказ. */
export function hallAlertKey(kind: HallAlertKind, reservationId: string, orderId?: number | null): string {
  return orderId == null ? `${kind}:${reservationId}` : `${kind}:${reservationId}:${orderId}`;
}

/**
 * Скрыть напоминания, отмеченные на этой станции, пока запись идёт: свежий ответ, прочитанный
 * до записи, не должен вернуть плашку. Без скрытых — тот же объект.
 */
export function hideAcked(alerts: HallAlerts, hidden: ReadonlySet<string>): HallAlerts {
  if (hidden.size === 0) return alerts;
  return {
    ...alerts,
    hookah: alerts.hookah.filter((a) => !hidden.has(hallAlertKey("hookah", a.reservationId))),
    matches: alerts.matches.filter((a) => !hidden.has(hallAlertKey("order_match", a.reservationId, a.orderId))),
    paid: alerts.paid.filter((a) => !hidden.has(hallAlertKey("paid", a.reservationId))),
  };
}

/**
 * Опоздание к резерву для вопроса «Гости опоздали?» по часам базы — то же правило, что у
 * посадки (`crm_reservation_command`, 479): целые минуты между началами минут, раньше — 0.
 * `offsetMs` — насколько часы базы впереди часов устройства (из `now` ответа).
 */
export function alertLateMinutes(startsAt: string, deviceNowMs: number, offsetMs = 0): number {
  const start = Date.parse(startsAt);
  if (!Number.isFinite(start)) return 0;
  const minute = (ms: number) => Math.floor(ms / 60_000);
  return Math.max(0, minute(deviceNowMs + offsetMs) - minute(start));
}

/** Насколько часы базы впереди часов устройства; ответ без `now` — 0. */
export function serverClockOffset(now: string | null, receivedAtMs: number): number {
  const server = now ? Date.parse(now) : NaN;
  return Number.isFinite(server) ? server - receivedAtMs : 0;
}

/**
 * Отказ базы для станции: у «Резервов» он кончается на «Обновите зал», а на станции зала
 * нет — «… — проверьте карточку ещё раз». Остальные тексты — как есть.
 */
export function stationSeatErrorText(text: string): string {
  const m = /^(.*?)\.?\s*Обновите зал\.?$/.exec(text.trim());
  return m && m[1] ? `${m[1]} — проверьте карточку ещё раз` : text;
}
