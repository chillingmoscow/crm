/**
 * Подразделения кальянных мастеров по правилам удержаний — для подсказки плательщика у
 * актов из Sheerly (`acts-actions.ts`). Плательщика у актов журнала ставит база по типу
 * акта: private.writeoff_auto_payer, миграция 531.
 *
 * Без импортов из `@/...`: тест-раннер не резолвит alias из tsconfig.
 */

/** Версия правил удержаний: нужна только раскладка групп по подразделениям. */
export type WriteoffSuggestionRuleVersion = {
  version: number;
  valid_from: string;
  groups: Array<{ id: string; name: string; departmentIds?: string[] }>;
};

/** Название группы правил «Кальянные мастера». */
const MASTERS_NAME = "кальянные мастера";

const norm = (s: string) =>
  s
    .normalize("NFKC")
    .toLocaleLowerCase("ru-RU")
    .replace(/ё/g, "е")
    .replace(/\s+/g, " ")
    .trim();

/** Версия правил, действующая на дату: самая поздняя `valid_from <= asOf`, при равенстве - старшая. */
function ruleVersionOn<T extends { version: number; valid_from: string }>(
  versions: readonly T[],
  asOf: string,
): T | null {
  let best: T | null = null;
  for (const v of versions) {
    if (v.valid_from > asOf) continue;
    if (
      !best ||
      v.valid_from > best.valid_from ||
      (v.valid_from === best.valid_from && v.version > best.version)
    )
      best = v;
  }
  return best;
}

/**
 * Подразделения кальянных мастеров по правилам удержаний на дату акта: группа
 * с ID `masters` (её создаёт перенос прежних правил) или с названием
 * «Кальянные мастера». Пусто, если такой группы нет или у неё нет подразделений.
 */
export function masterDepartmentIds(
  versions: readonly WriteoffSuggestionRuleVersion[],
  asOf: string,
): string[] {
  const rule = ruleVersionOn(versions, asOf);
  if (!rule) return [];
  const ids = rule.groups
    .filter((g) => g.id === "masters" || norm(g.name) === MASTERS_NAME)
    .flatMap((g) => g.departmentIds ?? []);
  return [...new Set(ids)];
}
