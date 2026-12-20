/**
 * Сетка главной станции на широком экране (12 колонок) — вариант А утверждённого
 * макета (docs/superpowers/specs/assets/2026-12-01-station-polish.html). Три ряда:
 *
 * 1. Плитки-цифры одинаковой ширины: «Оборот», «Чаевые», «Депозиты» — от блока
 *    «Показатели дня», «На смене» — от блока «Смена сейчас». Порядок плиток — по
 *    порядку блоков. Выключен блок — нет его плиток; остальные делят ряд поровну.
 * 2. Колонки одной высоты: «Смена сейчас», «Резервы сегодня», «Задачи на сегодня» —
 *    сколько включено, столько равных колонок, в заданном порядке.
 * 3. «Выплаты» — во всю ширину.
 *
 * Плитки всегда сверху: это сводка. Колонки и «Выплаты» идут в порядке блоков —
 * «Выплаты», поставленные выше всех колонок, встают над ними.
 * На узком экране всё идёт столбиком (это решает страница, не эта функция).
 */
import type { HomeBlock } from "./home-blocks.ts";

export type HomeRow = 1 | 2 | 3;
/** Ширина плитки или колонки в 12-колоночной сетке. */
export type HomeSpan = 3 | 4 | 6 | 12;

/** Сколько плиток даёт блок. */
export const HOME_TILES: Partial<Record<HomeBlock, number>> = { metrics: 3, shift: 1 };
const COLUMN_BLOCKS: ReadonlySet<HomeBlock> = new Set(["shift", "reservations", "tasks"]);

export type HomeLayout = {
  /** Ряд и ширина каждой плитки; `null` — плиток нет. */
  tiles: { row: HomeRow; span: HomeSpan; count: number } | null;
  /** Ряд и ширина каждой колонки; `null` — колонок нет. */
  columns: { row: HomeRow; span: HomeSpan; blocks: HomeBlock[] } | null;
  /** Ряд «Выплат»; `null` — блок не показан. */
  payouts: HomeRow | null;
};

const SPAN_BY_COUNT: Record<number, HomeSpan> = { 1: 12, 2: 6, 3: 4, 4: 3 };

export function homeLayout(blocks: readonly HomeBlock[]): HomeLayout {
  const count = blocks.reduce((n, b) => n + (HOME_TILES[b] ?? 0), 0);
  const columnBlocks = blocks.filter((b) => COLUMN_BLOCKS.has(b));
  const payoutsIndex = blocks.indexOf("payouts");
  let row: HomeRow = 1;
  const next = () => {
    const r = row;
    row = (row + 1) as HomeRow;
    return r;
  };
  const tiles = count > 0 ? { row: next(), span: SPAN_BY_COUNT[count] ?? 3, count } : null;
  const payoutsFirst = payoutsIndex >= 0 && columnBlocks.length > 0 && payoutsIndex < blocks.indexOf(columnBlocks[0]);
  const payoutsBefore = payoutsFirst ? next() : null;
  const columns = columnBlocks.length
    ? { row: next(), span: SPAN_BY_COUNT[columnBlocks.length], blocks: columnBlocks }
    : null;
  const payouts = payoutsIndex < 0 ? null : (payoutsBefore ?? next());
  return { tiles, columns, payouts };
}
