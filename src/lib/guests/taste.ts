/**
 * Вкусовые категории гостей (миграция 489): владелец относит группы меню Quick Resto к
 * категориям («Чай», «Кальян», …) или помечает «не считать заказом» (депозит, перезабивка).
 * По ним портрет гостя считает «любит …» и пропускает служебные позиции. Настройка — на
 * аккаунт (`crm_guest_taste_config`), сохранение — полной заменой (`crm_guest_taste_save`).
 */
export type TasteCategory = { id: string; name: string };
export type TasteGroup = {
  id: string;
  name: string;
  /** Родительская группа меню; null — верхний уровень. */
  parent: string | null;
  /** Блюд и товаров в группе. */
  dishes: number;
  categoryId: string | null;
  /** «Не считать заказом». */
  ignored: boolean;
};
export type TasteConfig = { categories: TasteCategory[]; groups: TasteGroup[]; version: number };

/** Не больше категорий и знаков в названии — как проверяет база. */
export const TASTE_LIMITS = { categories: 30, name: 60 } as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function rec(x: unknown): Record<string, unknown> {
  return x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
}
function list(x: unknown): unknown[] {
  return Array.isArray(x) ? x : [];
}
function text(x: unknown): string | null {
  return typeof x === "string" && x.trim() ? x.trim() : null;
}
function id(x: unknown): string | null {
  return typeof x === "string" && UUID.test(x) ? x.toLowerCase() : null;
}

/** Ответ `crm_guest_taste_config` → настройка; категории — в порядке `sort`. */
export function parseTasteConfig(raw: unknown): TasteConfig {
  const o = rec(raw);
  const categories = list(o.categories)
    .map((x) => rec(x))
    .flatMap((r) => {
      const cid = id(r.id);
      const name = text(r.name);
      const sort = typeof r.sort === "number" ? r.sort : 0;
      return cid && name ? [{ id: cid, name, sort }] : [];
    })
    .sort((a, b) => a.sort - b.sort)
    .map(({ id: cid, name }) => ({ id: cid, name }));
  const known = new Set(categories.map((c) => c.id));
  const groups = list(o.groups).flatMap((x) => {
    const r = rec(x);
    const gid = id(r.id);
    const name = text(r.name);
    if (!gid || !name) return [];
    const ignored = r.ignored === true;
    const cat = id(r.categoryId);
    return [{
      id: gid,
      name,
      parent: text(r.parent),
      dishes: typeof r.dishes === "number" && r.dishes > 0 ? Math.round(r.dishes) : 0,
      categoryId: !ignored && cat && known.has(cat) ? cat : null,
      ignored,
    }];
  });
  const version = typeof o.version === "number" && Number.isInteger(o.version) ? o.version : 0;
  return { categories, groups, version };
}

/** Групп ни в категории, ни «не считать заказом». */
export function tasteUnassigned(groups: readonly TasteGroup[]): number {
  return groups.filter((g) => !g.ignored && !g.categoryId).length;
}

/**
 * Группы меню по родителю: сначала группы верхнего уровня (`parent: null`), затем по
 * родителям в алфавитном порядке; внутри — как пришли (база сортирует по названию).
 */
export function tasteGroupsByParent(groups: readonly TasteGroup[]): { parent: string | null; groups: TasteGroup[] }[] {
  const by = new Map<string | null, TasteGroup[]>();
  for (const g of groups) {
    const arr = by.get(g.parent);
    if (arr) arr.push(g);
    else by.set(g.parent, [g]);
  }
  return [...by.entries()]
    .sort(([a], [b]) => (a === null ? -1 : b === null ? 1 : a.localeCompare(b, "ru")))
    .map(([parent, gs]) => ({ parent, groups: gs }));
}

/** Ошибка названия категории (`index` — её место в списке) или null. */
export function tasteCategoryError(categories: readonly TasteCategory[], index: number): string | null {
  const name = categories[index]?.name.trim() ?? "";
  if (!name) return "Назовите категорию";
  if (name.length > TASTE_LIMITS.name) return `Не длиннее ${TASTE_LIMITS.name} знаков`;
  const key = name.toLocaleLowerCase("ru");
  if (categories.some((c, i) => i !== index && c.name.trim().toLocaleLowerCase("ru") === key))
    return "Такая категория уже есть";
  return null;
}

/** Настройку можно сохранить: названия заполнены и разные, категорий не больше 30. */
export function tasteConfigValid(config: Pick<TasteConfig, "categories">): boolean {
  return (
    config.categories.length <= TASTE_LIMITS.categories &&
    config.categories.every((_, i) => tasteCategoryError(config.categories, i) === null)
  );
}

/** Удалить категорию: её группы остаются без категории. */
export function removeTasteCategory(config: TasteConfig, categoryId: string): TasteConfig {
  return {
    ...config,
    categories: config.categories.filter((c) => c.id !== categoryId),
    groups: config.groups.map((g) => (g.categoryId === categoryId ? { ...g, categoryId: null } : g)),
  };
}

/** Сдвинуть категорию на шаг вверх (`-1`) или вниз (`1`); за край — без изменений. */
export function moveTasteCategory(config: TasteConfig, index: number, step: -1 | 1): TasteConfig {
  const to = index + step;
  if (index < 0 || index >= config.categories.length || to < 0 || to >= config.categories.length) return config;
  const categories = [...config.categories];
  [categories[index], categories[to]] = [categories[to], categories[index]];
  return { ...config, categories };
}

/** Значение выбора у группы: id категории, «не считать заказом» или «—». */
export const TASTE_IGNORE = "ignore";
export const TASTE_NONE = "none";
export function tasteGroupValue(g: Pick<TasteGroup, "categoryId" | "ignored">): string {
  return g.ignored ? TASTE_IGNORE : g.categoryId ?? TASTE_NONE;
}
export function setTasteGroupValue(config: TasteConfig, groupId: string, value: string): TasteConfig {
  return {
    ...config,
    groups: config.groups.map((g) =>
      g.id !== groupId
        ? g
        : value === TASTE_IGNORE
          ? { ...g, categoryId: null, ignored: true }
          : value === TASTE_NONE
            ? { ...g, categoryId: null, ignored: false }
            : { ...g, categoryId: value, ignored: false },
    ),
  };
}

/**
 * Тело сохранения: категории по порядку (имя без пробелов по краям) и только отнесённые
 * группы — остальные база хранит без строки.
 */
export function tasteSavePayload(config: Pick<TasteConfig, "categories" | "groups">) {
  return {
    categories: config.categories.map((c) => ({ id: c.id, name: c.name.trim() })),
    groups: config.groups
      .filter((g) => g.ignored || g.categoryId)
      .map((g) => ({ id: g.id, categoryId: g.ignored ? null : g.categoryId, ignored: g.ignored })),
  };
}

/** Есть несохранённые изменения: сравнение того, что ушло бы в базу. */
export function tasteDirty(saved: TasteConfig | null, draft: TasteConfig | null): boolean {
  if (!saved || !draft) return false;
  return JSON.stringify(tasteSavePayload(saved)) !== JSON.stringify(tasteSavePayload(draft));
}

/**
 * Сохранение отклонено: настройку уже сохранили в другом окне (версия устарела). Текст —
 * `raise exception` в `crm_guest_taste_save`; экран предлагает «Загрузить актуальное».
 */
export function tasteConflict(message: string): boolean {
  return message.startsWith("Настройки изменились");
}

/**
 * Сохранено, но свежую настройку перечитать не удалось: черновик — то, что записано (имена
 * без пробелов по краям), версия — из ответа сохранения. Без этого форма осталась бы
 * «изменённой» со старой версией и следующее сохранение упёрлось бы в конфликт.
 */
export function tasteAfterSave(draft: TasteConfig, version: number): TasteConfig {
  return {
    ...draft,
    version,
    categories: draft.categories.map((c) => ({ ...c, name: c.name.trim() })),
  };
}
