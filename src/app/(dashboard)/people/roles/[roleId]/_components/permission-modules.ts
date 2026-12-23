import {
  BookOpen,
  Building2,
  CalendarDays,
  ChartNoAxesCombined,
  ConciergeBell,
  Files,
  MonitorSmartphone,
  PackageSearch,
  Settings as SettingsIcon,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";

/**
 * Вкладка «Права доступа» в карточке должности.
 *
 * Группы повторяют разделы меню (nav-sections.ts) в том же порядке, подразделы —
 * пункты меню. «Рабочая станция» — последней: в меню её нет. Подраздел задаётся
 * списком прав в уровнях, а не модулями БД: модули people, org, finance, sales
 * делятся между подразделами.
 *
 * Шкала уровней одна на всё: Своё · Просмотр · Работа · Полный. Уровни
 * кумулятивны, последний — все права подраздела. У «Расписания» и «Задач» уровень
 * «Своё» — пол без прав: своё расписание и свои задачи есть у всех всегда.
 * Набор, не совпадающий ни с одним уровнем, — «Свой набор».
 * Инварианты проверяет `permission-modules.test.mts`.
 *
 * Файл импортируется из node:test — без алиасов `@/…`.
 */

export type LevelId = "own" | "view" | "work" | "full";
export type DetectedLevel = LevelId | "none" | "custom";

export type PermissionLevel = {
  id: LevelId;
  label: string;
  /** Что даёт уровень, в словах пользователя. */
  description: string;
  /** ПОЛНЫЙ (кумулятивный) набор кодов уровня — выбор уровня выставляет ровно его. */
  codes: readonly string[];
};

export type PermissionSubsectionDef = {
  id: string;
  label: string;
  /** Кумулятивные уровни по возрастанию; [] — только строка-подсказка. */
  levels: readonly PermissionLevel[];
  /** Нижний уровень «Своё» без прав: «Нет доступа» в списке нет. */
  floor?: boolean;
  /** Один уровень — переключатель вместо списка. */
  toggle?: boolean;
  /** Серая строка: чем ещё открывается пункт меню. */
  note?: string;
};

export type PermissionGroupDef = {
  id: string;
  label: string;
  icon: LucideIcon;
  subsections: readonly PermissionSubsectionDef[];
};

export const LEVEL_LABELS: Record<DetectedLevel, string> = {
  none: "Нет доступа",
  own: "Своё",
  view: "Просмотр",
  work: "Работа",
  full: "Полный доступ",
  custom: "Свой набор",
};

type Step = { id: LevelId; description: string; add: readonly string[] };

/** Кумулятивные уровни: каждый следующий = предыдущий + `add`. */
function levels(...steps: Step[]): PermissionLevel[] {
  const acc: string[] = [];
  return steps.map(({ id, description, add }) => {
    acc.push(...add);
    return { id, label: LEVEL_LABELS[id], description, codes: [...acc] };
  });
}

// ── Люди ────────────────────────────────────────────────────────────────────

const PEOPLE: PermissionGroupDef = {
  id: "people",
  label: "Люди",
  icon: Users,
  subsections: [
    {
      id: "staff",
      label: "Сотрудники",
      levels: levels(
        { id: "view", description: "Видит список сотрудников", add: ["people.view_staff"] },
        {
          id: "work",
          description: "Открывает карточку с документами, правит данные, приглашает и увольняет",
          add: ["people.view_staff_details", "people.edit_staff", "people.invite_staff", "people.terminate_staff"],
        },
        { id: "full", description: "Ещё и удаляет сотрудников навсегда", add: ["people.delete_staff"] },
      ),
    },
    {
      id: "candidates",
      label: "Кандидаты",
      levels: levels({ id: "work", description: "Ведёт кандидатов: анкеты, собеседования, стажировки", add: ["people.manage_candidates"] }),
    },
    {
      id: "payroll",
      label: "Зарплата",
      levels: levels(
        { id: "own", description: "Видит свои начисления и выплаты", add: ["payroll.view_own"] },
        { id: "view", description: "Видит зарплату всей команды", add: ["payroll.view"] },
        { id: "work", description: "Загружает табель, проверяет начисления, учитывает выплаты", add: ["payroll.sync", "payroll.review", "payroll.pay"] },
        { id: "full", description: "Утверждает ведомости и настраивает оплату труда", add: ["payroll.approve", "payroll.configure"] },
      ),
    },
    {
      id: "roles",
      label: "Должности и подразделения",
      levels: levels(
        { id: "view", description: "Видит должности и подразделения", add: ["people.view_roles"] },
        {
          id: "full",
          description: "Создаёт должности и меняет их права, удаляет должности и подразделения",
          add: ["people.manage_roles", "people.delete_role", "people.delete_department"],
        },
      ),
    },
  ],
};

// ── График работы ───────────────────────────────────────────────────────────

const SCHEDULE: PermissionGroupDef = {
  id: "schedule",
  label: "График работы",
  icon: CalendarDays,
  subsections: [
    {
      id: "schedule_shifts",
      label: "Расписание",
      floor: true,
      levels: levels(
        { id: "own", description: "Видит опубликованный график команды и свои смены", add: [] },
        { id: "view", description: "Видит черновики, стажировки кандидатов и историю смен", add: ["schedule.view_all"] },
        {
          id: "work",
          description: "Создаёт, меняет, копирует и удаляет смены, назначает сотрудников",
          add: ["schedule.shift_create", "schedule.shift_edit", "schedule.shift_copy", "schedule.shift_delete", "schedule.shift_assign"],
        },
        { id: "full", description: "Публикует график и настраивает дополнительные позиции", add: ["schedule.shift_publish", "schedule.qualifications"] },
      ),
    },
    {
      id: "schedule_tasks",
      label: "Задачи",
      floor: true,
      levels: levels(
        { id: "own", description: "Видит и выполняет свои задачи", add: [] },
        {
          id: "work",
          description: "Проверяет выполнение, создаёт и меняет чек-листы",
          add: ["schedule.review", "schedule.checklist_create", "schedule.checklist_edit"],
        },
        { id: "full", description: "Публикует чек-листы и отправляет их в архив", add: ["schedule.checklist_publish", "schedule.checklist_archive"] },
      ),
    },
    {
      id: "schedule_templates",
      label: "Шаблоны смен",
      levels: levels(
        { id: "work", description: "Создаёт, меняет и копирует шаблоны смен", add: ["schedule.template_create", "schedule.template_edit", "schedule.template_copy"] },
        { id: "full", description: "Ещё и отправляет шаблоны в архив", add: ["schedule.template_archive"] },
      ),
    },
  ],
};

// ── Продажи ─────────────────────────────────────────────────────────────────

const SALES: PermissionGroupDef = {
  id: "sales",
  label: "Продажи",
  icon: ChartNoAxesCombined,
  subsections: [
    {
      id: "sales_shifts",
      label: "Смены и статистика",
      levels: levels(
        { id: "view", description: "Видит смены, статистику и допродажи команды", add: ["sales.view_shifts"] },
        { id: "work", description: "Загружает смены из Quick Resto, исправляет показатели, выгружает", add: ["sales.sync_shifts", "sales.adjust_shifts", "sales.export_shifts"] },
        { id: "full", description: "Задаёт план продаж и настраивает расчёт смен", add: ["sales.plan", "sales.configure_shifts"] },
      ),
    },
    {
      id: "upsells",
      label: "Допродажи",
      note: "Допродажи команды — с уровнем «Смены и статистика: Просмотр»",
      levels: levels({ id: "own", description: "Видит свою прибавку за допродажи по дням", add: ["sales.view_own_upsells"] }),
    },
  ],
};

// ── Организация ─────────────────────────────────────────────────────────────

const ORG: PermissionGroupDef = {
  id: "org",
  label: "Организация",
  icon: Building2,
  subsections: [
    {
      id: "account",
      label: "Аккаунт",
      levels: levels(
        { id: "view", description: "Видит данные аккаунта", add: ["org.view_account"] },
        { id: "full", description: "Редактирует аккаунт", add: ["org.manage_account"] },
      ),
    },
    {
      id: "legal_entities",
      label: "Юридические лица",
      levels: levels(
        { id: "view", description: "Видит юрлица", add: ["org.view_legal_entities"] },
        { id: "work", description: "Добавляет и правит юрлица", add: ["org.manage_legal_entities"] },
        { id: "full", description: "Ещё и удаляет юрлица", add: ["org.delete_legal_entity"] },
      ),
    },
    {
      id: "venues",
      label: "Заведения",
      levels: levels(
        { id: "view", description: "Видит заведения", add: ["org.view_venues"] },
        { id: "work", description: "Добавляет и правит заведения", add: ["org.manage_venues"] },
        { id: "full", description: "Ещё и удаляет заведения", add: ["org.delete_venue"] },
      ),
    },
    {
      id: "stores",
      label: "Склады",
      levels: levels(
        { id: "view", description: "Видит склады", add: ["inventory.view_stores"] },
        { id: "full", description: "Связывает склады с заведениями", add: ["inventory.manage_stores"] },
      ),
    },
    {
      id: "audit",
      label: "Журнал событий",
      levels: levels({ id: "view", description: "Видит журнал событий аккаунта", add: ["org.view_audit"] }),
    },
  ],
};

// ── Финансы ─────────────────────────────────────────────────────────────────

const FINANCE: PermissionGroupDef = {
  id: "finance",
  label: "Финансы",
  icon: Wallet,
  subsections: [
    {
      id: "finance_operations",
      label: "Операции",
      levels: levels(
        {
          id: "view",
          description: "Видит дашборд, транзакции, разбор и повторяющиеся платежи",
          add: ["finance.view_dashboard", "finance.view_transactions", "finance.view_attachments"],
        },
        {
          id: "work",
          description: "Создаёт транзакции, правит свои, прикрепляет файлы, выгружает",
          add: ["finance.create_transaction", "finance.update_transaction", "finance.upload_attachments", "finance.export"],
        },
        {
          id: "full",
          description: "Правит и удаляет любые транзакции, видит все юрлица и заведения",
          add: [
            "finance.update_any_transaction",
            "finance.delete_transaction",
            "finance.delete_attachments",
            "finance.view_all_legal_entities",
            "finance.view_all_venues",
          ],
        },
      ),
    },
    {
      id: "finance_references",
      label: "Справочники и правила",
      levels: levels(
        { id: "view", description: "Видит счета и кассы, статьи и контрагентов", add: ["finance.view_bank_accounts", "finance.view_categories", "finance.view_counterparties"] },
        {
          id: "work",
          description: "Ведёт счета, статьи, контрагентов и правила разнесения",
          add: ["finance.manage_bank_accounts", "finance.manage_categories", "finance.manage_counterparties", "finance.manage_posting_rules"],
        },
        {
          id: "full",
          description: "Ещё и удаляет счета, статьи и контрагентов навсегда",
          add: ["finance.delete_bank_account", "finance.delete_category", "finance.delete_counterparty"],
        },
      ),
    },
  ],
};

// ── Номенклатура ────────────────────────────────────────────────────────────

const CATALOG: PermissionGroupDef = {
  id: "catalog",
  label: "Номенклатура",
  icon: PackageSearch,
  subsections: [
    {
      id: "catalog_items",
      label: "Ингредиенты, блюда, полуфабрикаты",
      levels: levels(
        { id: "view", description: "Видит номенклатуру", add: ["inventory.view_products"] },
        { id: "full", description: "Редактирует позиции и их фото", add: ["inventory.manage_products"] },
      ),
    },
  ],
};

// ── Документы ───────────────────────────────────────────────────────────────

const DOCUMENTS: PermissionGroupDef = {
  id: "documents",
  label: "Документы",
  icon: Files,
  subsections: [
    {
      id: "inventory_acts",
      label: "Акты инвентаризации",
      levels: levels(
        {
          id: "own",
          description: "Заполняет назначенные ему акты, видит и комментирует итоги",
          add: ["inventory.fill_assigned_documents", "inventory.comment_results", "inventory.view_results"],
        },
        {
          id: "work",
          description: "Ведёт все акты: назначает, пересчитывает, правит итоги, синхронизирует Quick Resto, решает, кто платит за списания",
          add: [
            "inventory.view_documents",
            "inventory.manage_documents",
            "inventory.adjust_results",
            "inventory.recount_documents",
            "inventory.assign_writeoff_pool",
            "inventory.sync_quickresto",
            "inventory.use_ai_suggestions",
          ],
        },
        {
          id: "full",
          description: "Проводит акты, ставит удержания в зарплату, видит все заведения",
          add: ["inventory.finalize_results", "inventory.post_deductions", "inventory.view_all_venues"],
        },
      ),
    },
    {
      id: "supplies",
      label: "Приходные накладные",
      note: "Весь список и оплата открываются и правом «Финансы → Операции: Просмотр»",
      levels: levels(
        { id: "own", description: "Вносит свои накладные, до проведения меняет и удаляет их", add: ["stock.create_supplies"] },
        {
          id: "full",
          description: "Видит накладные всей команды с ценами, проводит, отклоняет и отменяет их",
          add: ["stock.post_supplies"],
        },
      ),
    },
    {
      id: "writeoffs",
      label: "Акты списаний",
      note: "Журнал списаний открывается правом «Акты инвентаризации: Своё»",
      levels: levels(
        { id: "own", description: "Оформляет свои акты, до проведения меняет и удаляет их", add: ["stock.create_acts"] },
        {
          id: "full",
          description: "Проводит, отклоняет и отменяет списания всей команды",
          add: ["stock.post_acts"],
        },
      ),
    },
    {
      id: "cooking",
      label: "Акты приготовлений",
      levels: levels(
        { id: "own", description: "Оформляет свои акты, до проведения меняет и удаляет их", add: ["stock.create_cooking"] },
        {
          id: "full",
          description: "Проводит, отклоняет и отменяет приготовления всей команды",
          add: ["stock.post_cooking"],
        },
      ),
    },
    {
      id: "processing",
      label: "Акты переработки",
      levels: levels(
        { id: "own", description: "Оформляет переработку: свои акты проводятся сразу", add: ["stock.create_processing"] },
        {
          id: "full",
          description: "Видит переработки всей команды, отменяет, исправляет и проводит их",
          add: ["stock.post_processing"],
        },
      ),
    },
  ],
};

// ── CRM ─────────────────────────────────────────────────────────────────────

const CRM: PermissionGroupDef = {
  id: "crm",
  label: "CRM",
  icon: ConciergeBell,
  subsections: [
    {
      id: "reservations",
      label: "Резервы",
      levels: levels(
        { id: "view", description: "Видит резервы и столы", add: ["crm.view_reservations"] },
        { id: "work", description: "Создаёт, меняет и отменяет резервы", add: ["crm.manage_reservations", "crm.cancel_reservation"] },
        { id: "full", description: "Удаляет резервы без следа в истории гостя, с причиной", add: ["crm.delete_reservations"] },
      ),
    },
    {
      id: "guests",
      label: "Гости",
      levels: levels(
        { id: "view", description: "Видит базу гостей и лояльность", add: ["crm.view_guests", "crm.view_loyalty"] },
        { id: "work", description: "Открывает карточку гостя и ведёт гостей", add: ["crm.view_guest_details", "crm.manage_guests"] },
        { id: "full", description: "Настраивает лояльность и правит баланс гостя вручную", add: ["crm.manage_loyalty", "crm.adjust_loyalty_balance"] },
      ),
    },
  ],
};

// ── База знаний ─────────────────────────────────────────────────────────────

const KB: PermissionGroupDef = {
  id: "kb",
  label: "База знаний",
  icon: BookOpen,
  subsections: [
    {
      id: "kb",
      label: "База знаний",
      levels: levels(
        { id: "view", description: "Читает и комментирует страницы, задаёт вопросы AI", add: ["kb.view_pages", "kb.comment_pages", "kb.ask_ai"] },
        {
          id: "work",
          description: "Пишет и правит свои страницы, прикрепляет файлы, смотрит историю",
          add: ["kb.create_pages", "kb.edit_own_pages", "kb.manage_attachments", "kb.use_ai", "kb.view_version_history", "kb.export_pages"],
        },
        {
          id: "full",
          description: "Правит и удаляет любые страницы, ведёт шаблоны, назначает обязательное чтение",
          add: [
            "kb.edit_any_page",
            "kb.delete_pages",
            "kb.lock_pages",
            "kb.import_pages",
            "kb.manage_templates",
            "kb.manage_required_reading",
            "kb.view_analytics",
          ],
        },
      ),
    },
  ],
};

// ── Настройки ───────────────────────────────────────────────────────────────

const SETTINGS: PermissionGroupDef = {
  id: "settings",
  label: "Настройки",
  icon: SettingsIcon,
  subsections: [
    {
      id: "settings",
      label: "Настройки и интеграции",
      levels: levels(
        {
          id: "work",
          description: "Ищет реквизиты по ИНН и управляет рассылками — без пунктов меню",
          add: ["settings.use_dadata", "settings.manage_notifications"],
        },
        { id: "full", description: "Открывает настройки, подключает интеграции, управляет подпиской", add: ["settings.manage_integrations", "settings.manage_billing"] },
      ),
    },
  ],
};

// ── Рабочая станция ─────────────────────────────────────────────────────────

const WORKSTATION: PermissionGroupDef = {
  id: "workstation",
  label: "Рабочая станция",
  icon: MonitorSmartphone,
  subsections: [
    {
      id: "workstation_access",
      label: "Доступ к рабочей станции",
      toggle: true,
      levels: levels({
        id: "full",
        description: "На компьютере заведения: главная смены, резервы, гости, график, задачи и база знаний. Вне станции действуют остальные права должности.",
        add: ["workstation.access", "payroll.hand_out"],
      }),
    },
  ],
};

/** Порядок на странице — как в меню, станция последней. */
export const PERMISSION_GROUPS: readonly PermissionGroupDef[] = [
  PEOPLE,
  SCHEDULE,
  SALES,
  ORG,
  FINANCE,
  CATALOG,
  DOCUMENTS,
  CRM,
  KB,
  SETTINGS,
  WORKSTATION,
];

export const PERMISSION_SUBSECTIONS: readonly PermissionSubsectionDef[] =
  PERMISSION_GROUPS.flatMap((g) => g.subsections);

/** Группа для прав, которых ещё нет в раскладке (новая миграция). */
export const OTHER_GROUP_LABEL = "Другое";

/** Все коды подраздела (= последний уровень). */
export function subsectionCodes(s: PermissionSubsectionDef): ReadonlySet<string> {
  return new Set(s.levels.flatMap((l) => l.codes));
}

/**
 * Подраздел для прав модуля без раскладки: один уровень «Полный доступ».
 * Право не теряется со страницы, пока его не разложили по уровням.
 */
export function fallbackSubsection(module: string, codes: readonly string[]): PermissionSubsectionDef {
  return {
    id: `module:${module}`,
    label: module,
    levels: [{ id: "full", label: LEVEL_LABELS.full, description: "Все права раздела", codes: [...codes] }],
  };
}

/**
 * Уровень подраздела по выданным правам.
 *
 * `available` — коды подраздела, которые реально есть в БД. Уровень
 * сравнивается только по ним: если миграция с новым правом ещё не применена,
 * «Полный доступ» всё равно узнаётся.
 */
export function detectLevel(
  s: PermissionSubsectionDef,
  granted: ReadonlySet<string>,
  available?: ReadonlySet<string>,
): DetectedLevel {
  if (granted.size === 0) return s.floor ? "own" : "none";
  for (const level of s.levels) {
    const codes = available ? level.codes.filter((c) => available.has(c)) : level.codes;
    if (codes.length === granted.size && codes.every((c) => granted.has(c))) return level.id;
  }
  return "custom";
}

/** Порядок прав в панели: как в уровнях, неизвестные — в конце. */
export function codeOrder(s: PermissionSubsectionDef): Map<string, number> {
  const order = new Map<string, number>();
  for (const level of s.levels) {
    for (const code of level.codes) if (!order.has(code)) order.set(code, order.size);
  }
  return order;
}
