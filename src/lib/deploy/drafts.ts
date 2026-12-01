/**
 * Черновики открытых форм на время выкатки (sessionStorage вкладки).
 *
 * Пока форма открыта, она держит свой черновик здесь (`writeDraft`); закрыли —
 * черновик стёрт (`clearDraft`). Перед перезагрузкой на новую версию
 * (`markDraftsForRestore`) отмечаются черновики, которые есть сейчас; после
 * перезагрузки страница с тем же адресом забирает их один раз
 * (`takeRestoreMarks`) и открывает формы с плашкой «Приложение обновилось».
 * Отметка живёт 10 минут: черновик не всплывёт завтра.
 *
 * Чистые функции над хранилищем — для тестов (`drafts.test.mts`).
 */

export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

const PREFIX = "sheerly:draft:";
const RESTORE_KEY = "sheerly:draft-restore";
export const RESTORE_MAX_AGE_MS = 10 * 60_000;

type Stored = { path: string; at: number; data: unknown };
type Marks = { at: number; forms: string[] };

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

/** Записать черновик формы (адрес страницы — чтобы не открыть его на другой). */
export function writeDraft(s: DraftStorage, form: string, path: string, data: unknown, now: number): void {
  safe(() => s.setItem(PREFIX + form, JSON.stringify({ path, at: now, data } satisfies Stored)), undefined);
}

export function clearDraft(s: DraftStorage, form: string): void {
  safe(() => s.removeItem(PREFIX + form), undefined);
}

function readStored(s: DraftStorage, form: string): Stored | null {
  return safe(() => {
    const raw = s.getItem(PREFIX + form);
    if (!raw) return null;
    const v = JSON.parse(raw) as Stored;
    return v && typeof v.path === "string" && typeof v.at === "number" ? v : null;
  }, null);
}

function draftForms(s: DraftStorage): string[] {
  return safe(() => {
    const out: string[] = [];
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k?.startsWith(PREFIX)) out.push(k.slice(PREFIX.length));
    }
    return out;
  }, []);
}

/**
 * Перед перезагрузкой на новую версию: отметить черновики открытых сейчас форм
 * (`open` — их имена; без списка — все черновики вкладки). Черновик, оставшийся
 * от формы, открытой до ручной перезагрузки, в список не попадает. Возвращает число.
 */
export function markDraftsForRestore(s: DraftStorage, now: number, open?: readonly string[]): number {
  const forms = draftForms(s).filter((f) => !open || open.includes(f));
  if (forms.length === 0) return 0;
  safe(() => s.setItem(RESTORE_KEY, JSON.stringify({ at: now, forms } satisfies Marks)), undefined);
  return forms.length;
}

/**
 * После загрузки страницы: черновики, отмеченные перед перезагрузкой, для этого
 * адреса (форма → данные). Отметка снимается сразу — второй раз не всплывёт.
 */
export function takeRestoreMarks(s: DraftStorage, path: string, now: number): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const marks = safe(() => {
    const raw = s.getItem(RESTORE_KEY);
    return raw ? (JSON.parse(raw) as Marks) : null;
  }, null);
  if (!marks) return out;
  safe(() => s.removeItem(RESTORE_KEY), undefined);
  if (typeof marks.at !== "number" || !Array.isArray(marks.forms) || now - marks.at > RESTORE_MAX_AGE_MS) return out;
  for (const form of marks.forms) {
    const d = readStored(s, form);
    if (d && d.path === path) out.set(form, d.data);
  }
  return out;
}
