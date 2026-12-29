import type { StatusTone } from "@/components/ui/status-badge";
import { docNumber } from "../format/number.ts";
import type { StockActCard } from "./acts/card.ts";
import { actStatusView } from "./acts/form.ts";
import { isPendingAct } from "./acts/pending.ts";
import type { WriteoffRow } from "./writeoff-view.ts";

/**
 * Журнал списаний — один список: акты Quick Resto и акты, оформленные в Sheerly. Акт из
 * Sheerly уходит в Quick Resto черновиком и находится в журнале по номеру документа; пока
 * журнал его не получил (обновляется раз в день) или акт не отправлен, показываем саму
 * запись Sheerly.
 */

/** Какие акты показать — фильтр «Акты» в условиях списка. */
export type ActsView = "all" | "pending" | "mine";

/** Строка журнала с актом Sheerly, если документ оформлен в приложении. */
export type JournalRow = WriteoffRow & { act?: StockActCard; statusTone?: StatusTone };

/** Имя строки журнала, пока Quick Resto не дал номер. */
export const NO_NUMBER = "Без номера";

/**
 * Номер акта для показа: «№ АС3310», у акта из двух документов — «№ АС3310, № АС3311».
 * `row.name` остаётся как есть: по нему акт ищут и сопоставляют с журналом.
 */
export function writeoffNumber(name: string): string {
  if (!name || name === NO_NUMBER) return docNumber(null);
  return name.split(", ").map(docNumber).join(", ");
}

/** Дата акта по календарю заведения. */
function dayIn(value: string, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
}

function statusOf(act: StockActCard): { status: string; statusTone: StatusTone } {
  const view = actStatusView(act.status);
  return { status: view?.label ?? "Черновик", statusTone: view?.tone ?? "neutral" };
}

export function mergeActs(
  rows: WriteoffRow[],
  acts: readonly StockActCard[],
  /** Подпись плательщика, выбранного у акта Sheerly. */
  payerLabel: (payer: NonNullable<StockActCard["payer"]>) => string,
  timezone: string,
): JournalRow[] {
  const byNumber = new Map(acts.flatMap((a) => a.qrNumbers.map((n) => [n, a] as const)));
  const found = new Set<string>();
  // Документа больше нет в Quick Resto: в суммы и удержание он не входит, в списке его не показываем.
  // Правка пересоздаёт черновик с прежним номером, поэтому акт ищем только среди живых документов.
  const live = rows.filter((r) => !r.native?.missing_at);
  const merged: JournalRow[] = live.map((row) => {
    const act = byNumber.get(row.name);
    if (!act) return row;
    const date = dayIn(act.occurredAt, timezone);
    // Дату акта перенесли в другой месяц, а журнал ещё помнит прежний черновик: строка не его.
    if (row.date.slice(0, 7) !== date.slice(0, 7)) return row;
    found.add(act.id);
    // Quick Resto в журнале мог отстать: у непроведённого и только что проведённого акта
    // верны статус и дата Sheerly.
    return { ...row, date, act, ...statusOf(act) };
  });
  // Проведённый документ удалили прямо в Quick Resto: акта Sheerly тоже больше нет. У пропавшего
  // черновика (правка его пересоздала) акт остаётся.
  const removed = new Set(
    rows
      .filter((r) => r.native?.missing_at && r.native.payload?.processed)
      .map((r) => `${r.name}:${r.date.slice(0, 7)}`),
  );
  for (const act of acts) {
    if (found.has(act.id)) continue;
    const month = dayIn(act.occurredAt, timezone).slice(0, 7);
    if (act.status === "posted" && act.qrNumbers.length > 0 && act.qrNumbers.every((n) => removed.has(`${n}:${month}`)))
      continue;
    merged.push({
      id: `act:${act.id}`,
      date: dayIn(act.occurredAt, timezone),
      name: act.qrNumbers.join(", ") || NO_NUMBER,
      operator: null,
      reason: act.reason ?? "—",
      store: "—",
      quantity: null,
      total: null,
      issues: [],
      native: null,
      pool: act.payer ? payerLabel(act.payer) : "—",
      poolState: "none",
      act,
      ...statusOf(act),
    });
  }
  return merged.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}

/** Варианты фильтра «Акты» по правам; число — сколько таких актов в месяце. */
export function actsViewOptions(p: { canPost: boolean; canCreate: boolean; pending: number; mine: number }) {
  const count = (label: string, n: number) => (n > 0 ? `${label} · ${n}` : label);
  return [
    { value: "", label: "Все акты" },
    ...(p.canPost ? [{ value: "pending", label: count("Ждут проведения", p.pending) }] : []),
    ...(p.canCreate ? [{ value: "mine", label: count("Мои акты", p.mine) }] : []),
  ];
}

/** Отклонённый акт — не списание: его видит только автор в «Моих». */
export function actsViewRows(rows: readonly JournalRow[], view: ActsView, me: string | null): JournalRow[] {
  if (view === "mine") return rows.filter((r) => !!r.act && r.act.author.id === me);
  const live = rows.filter((r) => r.act?.status !== "rejected");
  return view === "pending" ? live.filter((r) => !!r.act && isPendingAct(r.act.status)) : live;
}

/**
 * Суммы позиций, которые сходятся с суммой акта. Quick Resto считает итог по неокруглённой
 * себестоимости, и с позициями он расходится на доли копейки: «64,23» сверху и «64,22» в
 * единственной строке. Такую разницу относим к самой крупной позиции; большую — не прячем.
 * Только для показа: удержание считается по суммам из акта.
 */
export function lineAmounts<T extends { amount: number | null }>(total: number | null, lines: T[]): T[] {
  if (total === null || !lines.length || lines.some((l) => l.amount === null)) return lines;
  const diff = total - lines.reduce((s, l) => s + l.amount!, 0);
  if (diff === 0 || Math.abs(diff) > 0.05 * lines.length) return lines;
  const top = lines.reduce((best, l, i) => (l.amount! > lines[best].amount! ? i : best), 0);
  return lines.map((l, i) => (i === top ? { ...l, amount: l.amount! + diff } : l));
}
