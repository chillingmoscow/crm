// Правила совпадения имён и склейки анкет гостей. Зеркало SQL private.crm_guest_merge_data
// (миграция 458). Без импортов через «@/»: модуль подключает скрипт под --experimental-strip-types.
import { firstPhoneKey } from "../hall/phone.ts";

/** Ключ телефона из свободного текста: 10 цифр абонента первого номера или null. */
export function phoneKey(raw: string | null | undefined): string | null {
  return firstPhoneKey(raw);
}

/** Слова имени: нижний регистр, «ё»→«е», всё кроме букв и цифр — разделитель. */
export function normalizeNameTokens(name: string | null | undefined): string[] {
  if (!name) return [];
  return name
    .normalize("NFC")
    .toLowerCase()
    .replaceAll("ё", "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter(Boolean);
}

/** Все слова более короткого имени входят в более длинное; пустое имя не совпадает ни с чем. */
export function namesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normalizeNameTokens(a);
  const y = normalizeNameTokens(b);
  if (!x.length || !y.length) return false;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  const set = new Set(long);
  return short.every((t) => set.has(t));
}

const LISTS = ["personality", "hobbies", "channels", "benefits", "logins", "cars"];
const BIRTH = ["day", "month", "year"];

/** Как trim() в Postgres: убирает только пробелы (не NBSP и табы, в отличие от String.trim). */
const sqlTrim = (s: string) => s.replace(/^ +| +$/g, "");

/** Пусто: null, "", строка из пробелов, []. */
function blank(v: unknown): boolean {
  return v === null || v === undefined || (Array.isArray(v) && v.length === 0) || (typeof v === "string" && sqlTrim(v) === "");
}

// Списки — строки (или объекты из строк), поэтому сравнение по JSON; 1 и 1.0 как в jsonb не различаем.
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}

function mergeContacts(x: string, y: string): string {
  const own = x.split(/\r?\n/);
  const extra: string[] = [];
  for (const raw of y.split(/\r?\n/)) {
    const line = sqlTrim(raw);
    if (!line) continue;
    const key = firstPhoneKey(line);
    const known = own.some((m) => sqlTrim(m).toLowerCase() === line.toLowerCase() || (key !== null && firstPhoneKey(m) === key));
    if (!known) extra.push(line);
  }
  return extra.length ? `${x}\n${extra.join("\n")}` : x;
}

/**
 * Склейка анкеты: заполненное у оставляемого не перетирается, пустое берётся у второго;
 * списки объединяются без повторов («сначала свои»); regular и recognized — «или»;
 * день, месяц и год рождения — одной группой; контакты — недостающие строки второго дописываются.
 */
export function mergeGuestData(keep: Record<string, unknown>, other: Record<string, unknown>): Record<string, unknown> {
  let r: Record<string, unknown> = { ...(keep ?? {}) };
  const o = other ?? {};
  for (const [k, y] of Object.entries(o)) {
    if (BIRTH.includes(k) || blank(y)) continue;
    const x = r[k];
    if (blank(x)) {
      r[k] = y;
    } else if ((k === "regular" || k === "recognized") && typeof x === "boolean" && typeof y === "boolean") {
      r[k] = x || y;
    } else if (LISTS.includes(k) && Array.isArray(x) && Array.isArray(y)) {
      const seen = new Set<string>();
      r[k] = [...x, ...y].filter((e) => {
        const s = stable(e);
        if (seen.has(s)) return false;
        seen.add(s);
        return true;
      });
    } else if (k === "contacts" && typeof x === "string" && typeof y === "string") {
      r[k] = mergeContacts(x, y);
    }
  }
  if (BIRTH.every((b) => blank(r[b])) && BIRTH.some((b) => !blank(o[b]))) {
    r = Object.fromEntries(Object.entries(r).filter(([k]) => !BIRTH.includes(k)));
    for (const b of BIRTH) if (!blank(o[b])) r[b] = o[b];
  }
  return r;
}
