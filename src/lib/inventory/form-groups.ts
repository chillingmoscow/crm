/**
 * Форма акта по категориям: «Овощи и зелень 4 из 6». Чистый модуль: его гоняет `node --test`.
 */
export type FormGroupInput = { id: string; name: string; path: string };

export type FormSection<T> = {
  key: string;
  /** Название самой категории. */
  title: string;
  /** Родительские категории, «Кухня / Холодный цех»; у верхних — `null`. */
  parent: string | null;
  items: T[];
};

/**
 * Позиции по категориям: категории — в порядке дерева (`groups` уже обойдены по нему), внутри —
 * как пришли. Без категории или с незнакомой — в конце, «Без категории».
 */
export function formSections<T extends { groupId: string | null }>(
  items: readonly T[],
  groups: readonly FormGroupInput[],
): FormSection<T>[] {
  const known = new Set(groups.map((g) => g.id));
  const byGroup = new Map<string, T[]>();
  const rest: T[] = [];
  for (const item of items) {
    if (!item.groupId || !known.has(item.groupId)) {
      rest.push(item);
      continue;
    }
    const list = byGroup.get(item.groupId);
    if (list) list.push(item);
    else byGroup.set(item.groupId, [item]);
  }
  const sections = groups.flatMap((g): FormSection<T>[] => {
    const list = byGroup.get(g.id);
    if (!list) return [];
    // Путь — «родитель / категория»: имя срезаем с конца, в нём самом может быть « / ».
    const parent = g.path.length > g.name.length ? g.path.slice(0, -g.name.length).replace(/ \/ $/, "") : "";
    return [{ key: g.id, title: g.name, parent: parent || null, items: list }];
  });
  if (rest.length) sections.push({ key: "none", title: "Без категории", parent: null, items: rest });
  return sections;
}

/** Дробную часть в поле пишем запятой, как в остальных полях приложения. */
export function amountText(value: string): string {
  return value.replace(".", ",");
}
