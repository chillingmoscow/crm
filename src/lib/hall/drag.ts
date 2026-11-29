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
  if (!r || (model.kind !== "seated" && model.kind !== "waiting" && model.kind !== "soon")) return null;
  if (r.state !== "seated" && r.state !== "booked") return null;
  // Гости прошлого дня, которых не закрыли, закрываются в том дне.
  if (r.carriedFrom) return null;
  return r.tableIds.length === 1 ? r : null;
}

export type DropRefusal = "same" | "closed" | "small" | "busy" | "no_console" | "not_vip";
export type DropVerdict<R extends HallReservation = HallReservation> =
  /**
   * `soon` — на столе скоро чужой резерв (статус «Скоро придут», до него ≤ 30 минут):
   * бросить можно, но сначала хостес подтверждает.
   */
  | { ok: true; soon?: R }
  | { ok: false; reason: DropRefusal; busy?: { from: number; to: number; overstay: boolean } };

/**
 * Куда можно бросить бронь `r`: стол свободен на период, который бронь займёт
 * на новом месте, и вмещает гостей — те же правила, что у «Пересадить»
 * (`moveRanking`, а он — правило базы `tableBounds`). Свой стол — «same»
 * (бросок туда ничего не делает), закрытые и архивные — «closed». Пары
 * столов не предлагаются: бросок — всегда один стол. Подходящий стол, к
 * которому скоро придут по чужому резерву (`soonOnTable`), — с `soon`.
 */
export function dropTargets<R extends HallReservation>(
  tables: HallTable[], rs: R[], r: HallReservation, nowMin: number,
): Map<string, DropVerdict<R>> {
  const ranking = moveRanking(tables, rs, r, nowMin);
  const out = new Map<string, DropVerdict<R>>();
  for (const t of tables) out.set(t.id, { ok: false, reason: r.tableIds.includes(t.id) ? "same" : "closed" });
  const others = rs.filter((o) => o.id !== r.id);
  for (const row of ranking.fit) {
    const soon = soonOnTable(row.table, others, nowMin);
    out.set(row.table.id, soon ? { ok: true, soon } : { ok: true });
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
 * Перенос, ещё не подтверждённый сервером: бронь с ревизией `revision` уже
 * показана на столах `tableIds`. Перестаёт действовать сам, как только с
 * сервера придёт бронь другой ревизии (перенос прошёл или бронь изменили).
 */
export type PendingMove = { revision: number; tableIds: string[] };

/**
 * Брони с неподтверждёнными переносами (оптимистичный перенос): карточка сразу
 * на новом столе, не дожидаясь ответа сервера. Без переносов — тот же массив.
 */
export function withPending<R extends HallReservation>(rs: R[], pending: ReadonlyMap<string, PendingMove>): R[] {
  if (pending.size === 0) return rs;
  let changed = false;
  const out = rs.map((r) => {
    const p = pending.get(r.id);
    if (!p || p.revision !== r.revision) return r;
    changed = true;
    return { ...r, tableIds: p.tableIds };
  });
  return changed ? out : rs;
}
