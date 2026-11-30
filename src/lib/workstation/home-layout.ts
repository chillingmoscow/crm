/**
 * Сетка главной станции на широком экране (12 колонок). Правило для любого
 * набора и порядка блоков:
 * - «Выплаты» — всегда на всю ширину;
 * - остальные блоки идут парами по порядку: широкий (показатели, резервы) и
 *   узкий (смена, задачи) — 7 + 5 (или 5 + 7, если узкий первым), два
 *   одинаковых — 6 + 6;
 * - блок без пары (последний или перед «Выплатами») — на всю ширину.
 * Порядок по умолчанию даёт ровно макет: 7 + 5, 7 + 5, 12.
 */
import type { HomeBlock } from "./home-blocks.ts";

export type GridSpan = 5 | 6 | 7 | 12;

const WIDE: ReadonlySet<HomeBlock> = new Set(["metrics", "reservations"]);
const FULL: ReadonlySet<HomeBlock> = new Set(["payouts"]);

export function homeGridSpans(blocks: readonly HomeBlock[]): GridSpan[] {
  const spans: GridSpan[] = [];
  let i = 0;
  while (i < blocks.length) {
    const a = blocks[i];
    const b = blocks[i + 1];
    if (FULL.has(a) || b === undefined || FULL.has(b)) {
      spans.push(12);
      i += 1;
      continue;
    }
    const wa = WIDE.has(a);
    const wb = WIDE.has(b);
    if (wa === wb) spans.push(6, 6);
    else spans.push(wa ? 7 : 5, wa ? 5 : 7);
    i += 2;
  }
  return spans;
}
