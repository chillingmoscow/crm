// Переработка: шаблон заведения («Табак: Сейф → Зал»), категория позиции и граммы. Чистые
// правила без React; те же категория и сумма — в базе (`stock_act_save`, 533).

export type ProcessingRule = { category: string; productId: string };
/** Шаблон, как он лежит в `stock_store_rules.processing_templates`. */
export type ProcessingTemplate = {
  id: string;
  name: string;
  fromStore: number;
  toStore: number;
  rules: ProcessingRule[];
};
/** Шаблон для формы: склады и позиции результата — названиями. */
export type ProcessingTemplateView = {
  id: string;
  name: string;
  fromTitle: string;
  toTitle: string;
  results: Array<{ category: string; name: string }>;
};

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Шаблоны из базы; испорченная запись пропускается. */
export function parseProcessingTemplates(raw: unknown): ProcessingTemplate[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((t) => {
    if (!isObject(t) || typeof t.id !== "string" || typeof t.name !== "string") return [];
    if (typeof t.fromStore !== "number" || typeof t.toStore !== "number" || !Array.isArray(t.rules)) return [];
    const rules = t.rules.flatMap((r) =>
      isObject(r) && typeof r.category === "string" && typeof r.productId === "string"
        ? [{ category: r.category, productId: r.productId }]
        : [],
    );
    return [{ id: t.id, name: t.name, fromStore: t.fromStore, toStore: t.toStore, rules }];
  });
}

/** Категория позиции — начало названия до « / »: «Стандарт / Sebero / Vanilla» → «Стандарт». */
export function categoryOf(name: string): string {
  return name.split(" / ")[0].trim();
}

/** Правило шаблона для позиции; undefined — шаблону она не подходит. */
export function ruleFor<T extends { category: string }>(rules: readonly T[], name: string): T | undefined {
  const category = categoryOf(name).toLocaleLowerCase("ru-RU");
  return rules.find((r) => r.category.toLocaleLowerCase("ru-RU") === category);
}

/** Мелкая единица весовых и объёмных позиций: в ней мастера считают и вводят. */
export function smallUnit(unitName: string | null): { label: string; factor: number } | null {
  const unit = (unitName ?? "").trim().toLowerCase().replace(/\.$/, "");
  if (unit === "кг" || unit === "килограмм") return { label: "г", factor: 1000 };
  if (unit === "л" || unit === "литр") return { label: "мл", factor: 1000 };
  return null;
}

/** «7 635 г», «2 шт»: количество переработки в мелкой единице, без хвостов плавающей точки. */
export function formatSmall(value: number | null | undefined, unitName: string | null): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const small = smallUnit(unitName);
  const shown = small ? Math.round(value * small.factor * 100) / 100 : value;
  const text = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: small ? 2 : 3 }).format(shown);
  return `${text} ${small?.label ?? unitName ?? "ед."}`;
}

/** Что появится на складе «куда»: сумма по категориям в порядке шаблона. */
export function processingResults(
  template: ProcessingTemplateView,
  lines: ReadonlyArray<{ name: string; quantity: number; unitName: string | null }>,
): Array<{ category: string; name: string; quantity: number; unitName: string | null }> {
  return template.results.flatMap((r) => {
    const own = lines.filter((l) => ruleFor(template.results, l.name)?.category === r.category);
    if (own.length === 0) return [];
    const quantity = Math.round(own.reduce((sum, l) => sum + l.quantity, 0) * 1e6) / 1e6;
    return [{ category: r.category, name: r.name, quantity, unitName: own[0].unitName }];
  });
}

/** Акт сейчас проводится сам: отправка в Quick Resto и проведение идут на сервере. */
export function isActInProgress(card: { autoPost: boolean; status: string; lastError: string | null }): boolean {
  return card.autoPost && !card.lastError && ["saved", "pending", "posting"].includes(card.status);
}
