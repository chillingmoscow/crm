import { csvCell } from "../sales/csv.ts";

/**
 * Экспорт и импорт формы акта инвентаризации в CSV: выгрузить список позиций,
 * заполнить «Факт» в Excel и загрузить обратно. Позиции сопоставляются по
 * колонке «ID» (не трогать), запасной ключ — «Артикул», если он однозначен.
 */
export type FormCsvRow = {
  id: string;
  article: string | null;
  name: string;
  group: string | null;
  unit: string | null;
  value: string;
};

export const FORM_CSV_HEADERS = ["ID", "Артикул", "Название", "Группа", "Ед. изм.", "Факт"] as const;

/** Excel с русской локалью открывает CSV с «;» и BOM; дробную часть пишем запятой. */
export function buildFormCsv(rows: FormCsvRow[]): string {
  const lines = [FORM_CSV_HEADERS.map((h) => csvCell(h)).join(";")];
  for (const r of rows) {
    lines.push(
      [r.id, r.article ?? "", r.name, r.group ?? "", r.unit ?? "", r.value.replace(".", ",")]
        .map((c) => csvCell(c))
        .join(";"),
    );
  }
  return "﻿" + lines.join("\r\n");
}

/** Разбор CSV с кавычками; разделитель («;», «,» или табуляция) определяется по первой строке. */
export function parseCsv(input: string): string[][] {
  const text = input.replace(/^﻿/, "");
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const count = (ch: string) => firstLine.split(ch).length - 1;
  const delimiter = count(";") >= count(",") && count(";") >= count("\t") ? ";" : count("\t") > count(",") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

export type FormCsvImport = {
  /** Новые значения «Факт» по id позиции акта. */
  updates: Record<string, string>;
  /** Строк файла, попавших в позиции акта (с числом). */
  matched: number;
  /** Строк с числом, которых нет среди позиций, доступных для заполнения. */
  unknown: number;
  /** Строк, где «Факт» — не неотрицательное число. */
  invalid: number;
  /** Строк с пустым «Фактом»: текущее значение остаётся. */
  blank: number;
  /** Ошибка структуры файла (нет нужных колонок). */
  error: string | null;
};

const norm = (s: string) => s.trim().toLowerCase().replace(/ё/g, "е");
const toAmount = (raw: string): number | null => {
  const s = raw.trim().replace(/\s/g, "").replace(",", ".");
  if (!s) return null;
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

/** Сопоставляет файл с позициями, которые сейчас можно заполнять. Ничего не меняет, а возвращает правки. */
export function applyFormCsv(text: string, items: { id: string; article: string | null }[]): FormCsvImport {
  const empty = { updates: {}, matched: 0, unknown: 0, invalid: 0, blank: 0 };
  const rows = parseCsv(text);
  if (rows.length < 2) return { ...empty, error: "В файле нет строк с позициями" };
  const head = rows[0].map(norm);
  const idCol = head.indexOf("id");
  const articleCol = head.indexOf("артикул");
  const valueCol = head.indexOf("факт");
  if (valueCol === -1 || (idCol === -1 && articleCol === -1))
    return { ...empty, error: "Не нашёл колонки «ID» (или «Артикул») и «Факт». Используйте файл, выгруженный из формы" };

  const byId = new Map(items.map((i) => [i.id, i.id]));
  const articleCount = new Map<string, number>();
  for (const i of items) if (i.article?.trim()) articleCount.set(norm(i.article), (articleCount.get(norm(i.article)) ?? 0) + 1);
  const byArticle = new Map(items.filter((i) => i.article?.trim() && articleCount.get(norm(i.article!)) === 1).map((i) => [norm(i.article!), i.id]));

  const result: FormCsvImport = { ...empty, updates: {}, error: null };
  for (const r of rows.slice(1)) {
    const raw = r[valueCol] ?? "";
    if (!raw.trim()) { result.blank++; continue; }
    const amount = toAmount(raw);
    if (amount === null) { result.invalid++; continue; }
    const id =
      (idCol !== -1 ? byId.get((r[idCol] ?? "").trim()) : undefined) ??
      (articleCol !== -1 ? byArticle.get(norm(r[articleCol] ?? "")) : undefined);
    if (!id) { result.unknown++; continue; }
    result.updates[id] = String(amount);
    result.matched++;
  }
  return result;
}
