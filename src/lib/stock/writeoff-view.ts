import { withoutNumberSign } from "../format/number.ts";
import { writeoffKindLabels, type StoredWriteoff } from "./writeoffs";
import { writeoffCounts, type WriteoffPoolAssignment } from "./writeoff-pools";
export type WriteoffPoolFilter =
  | "all"
  | "unassigned"
  | "shared"
  | "department"
  | "personal"
  | "excluded";
/** Как акт показан в колонке «Пул»: подпись, состояние и сама пометка. */
export type WriteoffPoolView = {
  pool: string;
  poolState: "assigned" | "unassigned" | "none";
  assignment?: WriteoffPoolAssignment;
};
export type WriteoffRow = WriteoffPoolView & {
  id: string;
  date: string;
  name: string;
  /** Сотрудник, на которого оформлен документ Quick Resto (личное потребление, акт на человека). */
  operator: string | null;
  status: string;
  reason: string;
  store: string;
  quantity: string | null;
  total: number | null;
  issues: string[];
  /** Документ Quick Resto; null — акт из Sheerly, которого в журнале ещё нет. */
  native: StoredWriteoff | null;
};
export function writeoffRows(
  documents: StoredWriteoff[],
  poolOf?: (d: StoredWriteoff) => WriteoffPoolView,
): WriteoffRow[] {
  return documents
    .map((d) => ({
      id: d.id,
      date: d.business_date,
      name: d.payload.number,
      operator: d.payload.operatorName,
      status: d.missing_at
        ? "Удалён в Quick Resto"
        : d.payload.processed
          ? "Проведён"
          : "Черновик",
      // У личного потребления причины нет: без подписи строка ничем не объяснена.
      reason:
        d.payload.reason ??
        (d.payload.kind === "personal" ? writeoffKindLabels.personal : "—"),
      store: d.payload.storeName,
      quantity: null,
      total: d.payload.total,
      issues: d.payload.issues,
      native: d,
      ...(poolOf?.(d) ?? { pool: "—", poolState: "none" as const }),
    }))
    .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}
export function writeoffTotal(rows: WriteoffRow[]) {
  const counted = rows.filter((r) => !!r.native && writeoffCounts(r.native));
  const known = counted.flatMap((r) => (r.total === null ? [] : [r.total]));
  return {
    value: known.length
      ? Math.round(known.reduce((s, n) => s + n, 0) * 100) / 100
      : null,
    known: known.length,
    total: counted.length,
  };
}
/** Shared by the on-screen table and a fresh CSV read. */
export function filterWriteoffs<T extends WriteoffRow>(
  rows: T[],
  month: string,
  search: string,
  pool: WriteoffPoolFilter = "all",
) {
  const needle = withoutNumberSign(search).normalize("NFKC").toLocaleLowerCase("ru-RU").trim();
  return rows.filter(
    (r) =>
      r.date.startsWith(month.slice(0, 7)) &&
      (pool === "all" ||
        (pool === "unassigned"
          ? r.poolState === "unassigned"
          : r.poolState === "assigned" && r.assignment?.pool === pool)) &&
      [
        r.name,
        r.operator ?? "",
        r.reason,
        r.store,
        r.pool,
        r.date,
        new Date(`${r.date}T12:00:00`).toLocaleDateString("ru-RU"),
        new Date(`${r.date}T12:00:00`).toLocaleDateString("ru-RU", {
          day: "numeric",
          month: "long",
          year: "numeric",
        }),
        ...(r.native?.payload.lines.flatMap((l) => [l.name, ...l.categories]) ??
          []),
      ]
        .join(" ")
        .normalize("NFKC")
        .toLocaleLowerCase("ru-RU")
        .includes(needle),
  );
}
