import type { TableCardModel } from "./card.ts";
import { formatClock } from "./time.ts";
import { moveRanking } from "./mini-card.ts";
import { tableState } from "./status.ts";
import type { HallReservation, HallTable } from "./types.ts";

/**
 * Перетаскивание в виде «Столы» экрана «Резервы»: карточку сидящих гостей
 * или ближайшего резерва бросают на другой стол. Для сидящих это
 * «Пересадить», для ещё не пришедших — смена стола резерва; оба — команда
 * `move`, время резерва не меняется. Резерв на несколько столов не тащится —
 * его пересаживают кнопками, где выбирают набор столов.
 */

/** Чью бронь можно схватить с карточки стола; null — карточка не тащится. */
export function dragSource<R extends HallReservation>(model: TableCardModel<R>): R | null {
  const r = model.main;
  // Несколько компаний за столом: непонятно, кого тащат, — пересаживают из мини-карточки.
  if (model.others.length > 0) return null;
  if (!r || (model.kind !== "seated" && model.kind !== "waiting" && model.kind !== "soon")) return null;
  if (r.state !== "seated" && r.state !== "booked") return null;
  // Гости прошлого дня, которых не закрыли, закрываются в том дне.
  if (r.carriedFrom) return null;
  return r.tableIds.length === 1 ? r : null;
}

export type DropRefusal = "same" | "closed" | "small" | "busy" | "no_console" | "not_vip";
export type DropVerdict<R extends HallReservation = HallReservation> =
  /**
   * `soon` — на столе скоро чужой резерв (статус «Скоро придут», до него ≤ 30 минут);
   * `deposit` — перенос на VIP-стол или с него: база пересчитает депозит. В обоих
   * случаях бросить можно, но сначала хостес подтверждает.
   */
  /** `shared` — за столом уже сидят или он держит резерв: гостей подсадят после вопроса (499). */
  | { ok: true; soon?: R; deposit?: true; shared?: true }
  | { ok: false; reason: DropRefusal; busy?: { from: number; to: number; overstay: boolean } };

/**
 * Куда можно бросить бронь `r`: стол свободен на период, который бронь займёт
 * на новом месте, и вмещает гостей — те же правила, что у «Пересадить»
 * (`moveRanking`, а он — правило базы `tableBounds`). Свой стол — «same»
 * (бросок туда ничего не делает), закрытые и архивные — «closed». Пары
 * столов не предлагаются: бросок — всегда один стол. Подходящий стол, к
 * которому скоро придут по чужому резерву (`soonOnTable`), — с `soon`; VIP-стол
 * вместо обычного или обычный вместо VIP — с `deposit`.
 *
 * `wants` — пожелания резерва к столу (PlayStation, VIP): резерв, который ещё
 * не пришёл, переносят только на подходящий стол, как в «Изменить»; сидящих
 * пересаживают без этой проверки, как «Пересадить».
 */
export function dropTargets<R extends HallReservation>(
  tables: HallTable[], rs: R[], r: HallReservation, nowMin: number,
  wants: { console: boolean; vip: boolean } = { console: false, vip: false },
): Map<string, DropVerdict<R>> {
  const ranking = moveRanking(tables, rs, r, nowMin, [], r.state === "seated" ? undefined : wants);
  const fromVip = tables.some((t) => r.tableIds.includes(t.id) && t.isVip);
  const out = new Map<string, DropVerdict<R>>();
  for (const t of tables) out.set(t.id, { ok: false, reason: r.tableIds.includes(t.id) ? "same" : "closed" });
  const others = rs.filter((o) => o.id !== r.id);
  for (const row of ranking.fit) {
    const soon = soonOnTable(row.table, others, nowMin);
    out.set(row.table.id, {
      ok: true,
      ...(soon ? { soon } : {}),
      ...(row.table.isVip !== fromVip ? { deposit: true as const } : {}),
      ...(row.shared ? { shared: true as const } : {}),
    });
  }
  for (const row of ranking.unfit) {
    out.set(row.table.id, row.busy
      ? { ok: false, reason: row.reason, busy: { from: row.busy.from, to: row.busy.to, overstay: row.busy.overstay } }
      : { ok: false, reason: row.reason });
  }
  return out;
}

/**
 * Чужой резерв, по которому к столу скоро придут: статус стола «Скоро придут»
 * (`tableState`, до резерва ≤ 30 минут). null — такого нет.
 */
export function soonOnTable<R extends HallReservation>(t: HallTable, rs: R[], nowMin: number): R | null {
  const s = tableState(t, rs, nowMin);
  return s.status === "soon" && s.next ? (s.next as R) : null;
}

/** Подпись на погашенной карточке под указателем: почему сюда нельзя. null — подписи нет (свой стол). */
export function refusalText(v: DropVerdict): string | null {
  if (v.ok) return null;
  switch (v.reason) {
    case "same": return null;
    case "closed": return "Стол закрыт";
    case "small": return "Гости не поместятся";
    case "no_console": return "Нет PlayStation";
    case "not_vip": return "Не VIP";
    case "busy":
      if (!v.busy) return "Занят";
      return v.busy.overstay ? `Занят с ${formatClock(v.busy.from)} · время вышло` : `Занят ${formatClock(v.busy.from)}–${formatClock(v.busy.to)}`;
  }
}

/**
 * Перенос, который экран уже показал (оптимистичный перенос): бронь, пришедшая
 * с сервера в ревизии `base`, показана на столах `tableIds`. `revision` — ревизия
 * брони после переноса, когда сервер его подтвердил (null — ответа ещё нет):
 * следующая команда по этой брони уходит с ней, даже если перечитать день не
 * удалось. Перенос перестаёт действовать сам, как только с сервера придёт бронь
 * другой ревизии (день перечитали, бронь изменили с другого устройства).
 */
export type PendingMove = { base: number; revision: number | null; tableIds: string[] };
export type PendingMoves = ReadonlyMap<string, PendingMove>;

export type PendingAction =
  /** Бросили (или «Отменить»): показать бронь ревизии `base` на столах `tableIds`. */
  | { type: "start"; id: string; base: number; tableIds: string[] }
  /** Сервер принял перенос: бронь теперь ревизии `revision`. */
  | { type: "confirm"; id: string; revision: number }
  /** Сервер отказал или ответа нет: бронь возвращается туда, где она по данным сервера. */
  | { type: "fail"; id: string }
  /** Пришли данные с сервера: убрать переносы, чья бронь уже другой ревизии или пропала. */
  | { type: "sync"; rs: readonly HallReservation[] };

/** Редьюсер оптимистичных переносов (`useTableDrag`). Ничего не поменялось — тот же объект. */
export function pendingMoves(m: PendingMoves, a: PendingAction): PendingMoves {
  switch (a.type) {
    case "start":
      return new Map(m).set(a.id, { base: a.base, revision: null, tableIds: a.tableIds });
    case "confirm": {
      const p = m.get(a.id);
      return p ? new Map(m).set(a.id, { ...p, revision: a.revision }) : m;
    }
    case "fail": {
      if (!m.has(a.id)) return m;
      const next = new Map(m);
      next.delete(a.id);
      return next;
    }
    case "sync": {
      const stale = [...m].filter(([id, p]) => a.rs.find((r) => r.id === id)?.revision !== p.base).map(([id]) => id);
      if (stale.length === 0) return m;
      const next = new Map(m);
      for (const id of stale) next.delete(id);
      return next;
    }
  }
}

/**
 * Брони с показанными переносами: бронь ревизии `base` — на новых столах и, если
 * сервер перенос подтвердил, с его ревизией. Без переносов — тот же массив.
 */
export function withPending<R extends HallReservation>(rs: R[], pending: PendingMoves): R[] {
  if (pending.size === 0) return rs;
  let changed = false;
  const out = rs.map((r) => {
    const p = pending.get(r.id);
    if (!p || p.base !== r.revision) return r;
    changed = true;
    return { ...r, tableIds: p.tableIds, revision: p.revision ?? r.revision };
  });
  return changed ? out : rs;
}
