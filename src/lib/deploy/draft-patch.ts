/**
 * Черновик правки как «что человек поменял», а не вся форма (безопасная выкатка).
 *
 * Пока шла выкатка, карточку мог поменять кто-то другой. Если после
 * перезагрузки вернуть форму целиком, его правки молча откатятся при
 * сохранении. Поэтому черновик хранит только поля, которые отличаются от
 * карточки на момент открытия формы (`draftChanges`), а после перезагрузки
 * они ложатся поверх свежей карточки (`applyDraftChanges`).
 */

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** Поля черновика, которые отличаются от исходной карточки. */
export function draftChanges<T extends object>(base: Partial<T> | null | undefined, draft: T): Partial<T> {
  const out: Record<string, unknown> = {};
  const from = (base ?? {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(draft)) {
    if (!same(v, from[k])) out[k] = v;
  }
  return out as Partial<T>;
}

/** Свежая карточка с правками из черновика поверх. */
export function applyDraftChanges<T extends object>(fresh: T, changes: Partial<T>): T {
  return { ...fresh, ...changes };
}
