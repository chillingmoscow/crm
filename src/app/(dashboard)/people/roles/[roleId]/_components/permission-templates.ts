import { PERMISSION_SUBSECTIONS, subsectionCodes, type LevelId } from "./permission-modules.ts";

/**
 * Шаблоны прав должности — готовые наборы «подраздел → уровень». Подразделы,
 * которых нет в шаблоне, — «Нет доступа» (у «Расписания» и «Задач» — «Своё»:
 * это пол, в шаблоне не указывается). Состав — по спецификации
 * docs/superpowers/specs/2026-11-30-role-permissions-redesign-design.md.
 *
 * Файл импортируется из node:test — без алиасов `@/…`.
 */

export type TemplateId = "employee" | "hostess" | "senior" | "manager" | "accountant";

export type PermissionTemplate = {
  id: TemplateId;
  label: string;
  description: string;
  /** id подраздела → уровень. */
  levels: Readonly<Record<string, LevelId>>;
};

const EMPLOYEE: Record<string, LevelId> = {
  payroll: "own",
  upsells: "own",
  inventory_acts: "own",
  writeoffs: "own",
  cooking: "own",
  kb: "view",
};

export const PERMISSION_TEMPLATES: readonly PermissionTemplate[] = [
  {
    id: "employee",
    label: "Сотрудник",
    description: "Своё расписание, задачи, зарплата и допродажи, чтение базы знаний",
    levels: EMPLOYEE,
  },
  {
    id: "hostess",
    label: "Хостес",
    description: "Как «Сотрудник», плюс резервы, гости и рабочая станция",
    levels: { ...EMPLOYEE, reservations: "full", guests: "work", workstation_access: "full" },
  },
  {
    id: "senior",
    label: "Старший смены",
    description: "Как «Сотрудник», плюс команда, график, задачи, смены и гости — на просмотр",
    levels: {
      ...EMPLOYEE,
      staff: "view",
      schedule_shifts: "view",
      schedule_tasks: "work",
      sales_shifts: "view",
      reservations: "view",
      guests: "view",
    },
  },
  {
    id: "manager",
    label: "Управляющий",
    description: "Ведёт команду, график, зарплату, смены, склад и гостей заведения",
    levels: {
      staff: "work",
      candidates: "work",
      payroll: "work",
      roles: "view",
      schedule_shifts: "full",
      schedule_templates: "full",
      schedule_tasks: "full",
      sales_shifts: "work",
      inventory_acts: "full",
      writeoffs: "full",
      cooking: "full",
      processing: "full",
      supplies: "full",
      catalog_items: "view",
      stores: "view",
      reservations: "full",
      guests: "work",
      kb: "full",
      finance_operations: "view",
    },
  },
  {
    id: "accountant",
    label: "Бухгалтер",
    description: "Финансы и выплаты зарплаты, юрлица и заведения на просмотр",
    levels: {
      payroll: "work",
      finance_operations: "full",
      finance_references: "full",
      legal_entities: "view",
      venues: "view",
      inventory_acts: "own",
      writeoffs: "own",
      cooking: "own",
      kb: "view",
    },
  },
];

export const DEFAULT_TEMPLATE_ID: TemplateId = "employee";

export function findTemplate(id: string | null | undefined): PermissionTemplate | undefined {
  return PERMISSION_TEMPLATES.find((t) => t.id === id);
}

/** Коды подраздела, которые шаблон ему выставляет (с учётом `available`). */
function expectedCodes(t: PermissionTemplate, subId: string, available: ReadonlySet<string>): Set<string> {
  const level = t.levels[subId];
  const s = PERMISSION_SUBSECTIONS.find((x) => x.id === subId);
  const codes = level ? (s?.levels.find((l) => l.id === level)?.codes ?? []) : [];
  return new Set(codes.filter((c) => available.has(c)));
}

/**
 * Полный набор прав шаблона. Права, которых нет в БД (`available`), пропускаются:
 * шаблон применяется без них и без ошибки.
 */
export function templateCodes(id: TemplateId, available: ReadonlySet<string>): Set<string> {
  const t = findTemplate(id);
  if (!t) return new Set();
  const out = new Set<string>();
  for (const subId of Object.keys(t.levels)) for (const c of expectedCodes(t, subId, available)) out.add(c);
  return out;
}

/** id подразделов, где выданные права расходятся с шаблоном. */
export function templateDiff(id: TemplateId, granted: ReadonlySet<string>, available: ReadonlySet<string>): string[] {
  const t = findTemplate(id);
  if (!t) return [];
  const out: string[] = [];
  for (const s of PERMISSION_SUBSECTIONS) {
    if (!s.levels.length) continue;
    const want = expectedCodes(t, s.id, available);
    const have = [...subsectionCodes(s)].filter((c) => available.has(c) && granted.has(c));
    if (have.length !== want.size || have.some((c) => !want.has(c))) out.push(s.id);
  }
  return out;
}
