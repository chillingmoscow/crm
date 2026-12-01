/**
 * Напоминания рабочей станции из «Резервов» (`public.crm_hall_alerts`, миграция 484):
 * - `hookah` — «Кальян к приходу»: за 15 минут до начала резерва (созданный позже — сразу),
 *   пока гость не пришёл; закрывается «Передал(а)»;
 * - `matches` — «это резерв?» (миграция 486): на столе резерва открылся заказ Quick Resto в окне
 *   [начало − 30 мин, конец резерва), гость ещё не пришёл; «Да, посадить» сажает, «Нет» скрывает.
 * Когда пора, решает база; здесь — разбор ответа и текст плашки.
 */

export type HookahAlert = {
  reservationId: string;
  /** Начало резерва по времени заведения, `HH:MM`. */
  time: string;
  /** Полное имя гостя; `null` — гость без имени или без карточки. */
  guest: string | null;
  /** Номера текущих столов резерва. */
  tables: string[];
  /** «Что приготовить»; `null` — на выбор мастера. */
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

export type HallAlerts = { hookah: HookahAlert[]; matches: OrderMatchAlert[] };

export type HallAlertKind = "hookah" | "order_match";

const EMPTY: HallAlerts = { hookah: [], matches: [] };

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
  return { hookah, matches };
}

/** Имя для плашки — первое слово полного имени. */
function firstName(guest: string | null): string {
  return guest?.trim().split(/\s+/)[0] || "без имени";
}

/** «стол 8» / «столы 8, 9»; без столов — пусто. */
function tablesText(tables: readonly string[]): string {
  if (tables.length === 0) return "";
  return `${tables.length > 1 ? "столы" : "стол"} ${tables.join(", ")}`;
}

/** «Приготовить кальян к 19:30 — Анастасия, стол 8 · двойное яблоко». */
export function hookahAlertText(a: Pick<HookahAlert, "time" | "guest" | "tables" | "mix">): string {
  const who = [firstName(a.guest), tablesText(a.tables)].filter(Boolean).join(", ");
  const mix = a.mix?.trim();
  return `Приготовить кальян к ${a.time} — ${who}${mix ? ` · ${mix}` : ""}`;
}

/**
 * «Похоже, пришёл Алексей (резерв на 15:00, стол 8)?» — стол, где открыт заказ. Пол не указан —
 * «пришёл(а)»; без имени — «пришли гости».
 */
export function orderMatchText(m: Pick<OrderMatchAlert, "guest" | "gender" | "time" | "tableCode">): string {
  const name = m.guest?.trim().split(/\s+/)[0];
  const who = !name ? "пришли гости" : `${m.gender === "female" ? "пришла" : m.gender === "male" ? "пришёл" : "пришёл(а)"} ${name}`;
  return `Похоже, ${who} (резерв на ${m.time}, стол ${m.tableCode})?`;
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
    hookah: alerts.hookah.filter((a) => !hidden.has(hallAlertKey("hookah", a.reservationId))),
    matches: alerts.matches.filter((a) => !hidden.has(hallAlertKey("order_match", a.reservationId, a.orderId))),
  };
}
