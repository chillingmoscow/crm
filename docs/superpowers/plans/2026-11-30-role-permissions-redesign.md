# Права должности: раскладка как в меню, «Своё», шаблоны — план работ

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Вкладка «Права доступа» должности повторяет меню. Уровни идут по единой шкале. Своя зарплата и свои допродажи открываются настоящими правами. Должность настраивается шаблоном.

**Architecture:** Одна миграция добавляет два права («своя зарплата», «свои допродажи»), закрывает свои строки зарплаты правом, добавляет RPC своих допродаж и колонку шаблона у должности. Раскладка вкладки и шаблоны — чистые модули в `people/roles/[roleId]/_components/` с тестами на `node:test`. Интерфейс (вариант А) собирается поверх них. Меню, зарплата, главная и допродажи переходят на новые права.

**Tech Stack:** Next.js 15 (App Router, server actions), Supabase/Postgres (RLS, SECURITY DEFINER), shadcn/ui (Sheet, Switch, Popover), `node:test`.

**Spec:** [docs/superpowers/specs/2026-11-30-role-permissions-redesign-design.md](../specs/2026-11-30-role-permissions-redesign-design.md)

## Global Constraints

- Номер миграции — `454_role_permissions_own_and_templates.sql`. 451–452 заняты веткой `claude/workstation-plan`, 453 — `claude/hall-polish`. Перед мержем перепроверить `git ls-tree origin/main supabase/migrations | tail` и открытые PR.
- Каждая `create or replace function` в `public`/`private` — с `set search_path = public, pg_catalog`. Тело брать из последней версии в `main` и открытых PR.
- SECURITY DEFINER-функции: `revoke all … from public, anon` и проверка `has_function_privilege` → `raise exception` в той же миграции.
- Тексты `raise exception` и всё, что видит пользователь, — по-русски. Экран «Резервы» здесь не трогаем.
- Server actions, вызываемые из браузера, оборачиваются в `actionResult(fn, "<русский fallback>")`, клиент разворачивает через `unwrapAction`. `redirect()` внутри не вызывать.
- Подтверждения — только `ConfirmDialog` / `useConfirm()` (`src/components/shared/confirm-dialog.tsx`).
- Токены, размеры, отступы — по `docs/design-system.md`. Не выдумывать. Мобильная вёрстка — по `docs/mobile-web.md`.
- Уровни (id → подпись): `none` «Нет доступа», `own` «Своё», `view` «Просмотр», `work` «Работа», `full` «Полный доступ», `custom` «Свой набор».
- Ни одна роль после выкатки не теряет того, что видела, и не получает прав сверх `payroll.view_own` и `sales.view_own_upsells`.
- Проверки перед push: `pnpm exec tsc --noEmit`, `pnpm lint`, `node --test --experimental-strip-types "src/**/*.test.mts"` по затронутым папкам.

## Review Focus

1. **Право из новой миграции, не разложенное ни в один подраздел.** Оно видно в «Другом», а выбор уровня в соседнем подразделе его не снимает. Тест — в задаче 2.
2. **Шаблон с правом, которого нет в БД** (`workstation.access` до вливания станции). Шаблон применяется без ошибки, остальное выставлено, отсутствующее пропущено. Тест — в задаче 3.
3. **Сотрудник без `payroll.view_own` открывает `/people/payroll` по прямой ссылке или читает таблицы через PostgREST.** Видит экран «нет доступа», строк ноль. SQL-тест — в задаче 1, страница — в задаче 6.
4. **Уволенный сотрудник или чужое заведение вызывает `sales_my_upsells`.** Пусто. SQL-тест — в задаче 1.
5. **Смена с прибавкой без суммы** (`amount: null`). В «Своих допродажах» показывается «не посчитано», в итог не входит, нулём не становится. Тест — в задаче 7.

---

### Task 1: Миграция 454 — новые права, своя зарплата по праву, RPC своих допродаж, шаблон у должности

**Files:**
- Create: `supabase/migrations/454_role_permissions_own_and_templates.sql`
- Create: `supabase/tests/role-permissions-own.sql`
- Modify: `src/types/database.ts` — колонка `roles.permission_template`, функция `sales_my_upsells` (точечно руками, без полного regen; см. CLAUDE.md)

**Interfaces:**
- Produces (SQL):
  - права `payroll.view_own` (module `payroll`, «Видит свою зарплату») и `sales.view_own_upsells` (module `sales`, «Видит свои допродажи»);
  - `private.payroll_my_employee_ids() returns uuid[]` — нынешнее тело `payroll_own_employee_ids` из 355, без проверки права;
  - `private.payroll_own_employee_ids()` — `payroll_my_employee_ids()`, если `has_permission('payroll.view_own')`, иначе `'{}'`;
  - `private.payroll_read(a, v, e)` — ветка «свои строки» (тело из 244) дополнительно требует `has_permission('payroll.view_own')`;
  - `public.sales_my_upsells(p_month date) returns table(business_date date, amount numeric, known boolean)`, SECURITY DEFINER, только `authenticated`;
  - `roles.permission_template text null`, check `in ('employee','hostess','senior','manager','accountant')`;
  - `public.seed_default_venue_roles_impl` (тело из 375) в конце выдаёт обоим новым правам всем ролям заведения.

- [ ] **Step 1: SQL-тест `supabase/tests/role-permissions-own.sql`**, шапка и прогон — как в `supabase/tests/payroll-kpi.sql` (сид `owner@test.com`, `waiter@test.com`). Проверки (`raise exception` при провале):
  - после миграции у каждой строки `roles` есть `payroll.view_own` и `sales.view_own_upsells` с `granted`;
  - официант с `payroll.view_own` видит свои строки `payroll_accruals` (`count(*) > 0` под `set local role authenticated` + `request.jwt.claims`), после снятия права у его роли — `0`;
  - `sales_my_upsells` под официантом отдаёт только даты его начислений с компонентом `kind = 'extra'`; без `sales.view_own_upsells` — исключение «Нет доступа к своим допродажам»;
  - официант с `fired_at` → `sales_my_upsells` отдаёт 0 строк;
  - `has_function_privilege('anon', 'public.sales_my_upsells(date)', 'execute') = false`; отозванную функцию под ролью не вызывать (segfault локального образа);
  - `seed_default_venue_roles_impl` на новом заведении → у всех созданных ролей оба права.

- [ ] **Step 2: Прогнать тест — падает** (миграции нет): `cat <(echo 'begin;') <(sed -E '/^[[:space:]]*begin;[[:space:]]*$/d' supabase/tests/role-permissions-own.sql) | docker exec -i supabase_db_crm psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -`. Ожидается ERROR про отсутствующее право или функцию.

- [ ] **Step 3: Написать миграцию.** Порядок: права → выдача всем существующим `roles` (`insert … on conflict (role_id, permission_id) do update set granted = true`) → функции → колонка → seed → проверки привилегий. `sales_my_upsells`:
  - месяц `[p_month, p_month + 1 month)` по `business_date`;
  - строки `payroll_accruals` с `employee_id = any(private.payroll_my_employee_ids())`, кроме `calculation_snapshot->>'kind' in ('monthly','adjustment')`, с хотя бы одним компонентом `kind = 'extra'`;
  - `amount` — сумма `extra`-компонентов, `known = false`, если у какого-то из них `amount` null (тогда `amount` null);
  - в начале `if not public.has_permission('sales.view_own_upsells') then raise exception 'Нет доступа к своим допродажам'`.

  Перед локальным прогоном проверить, что общие функции на общем стенде — свои (memory `local_db_shared_between_sessions`).

- [ ] **Step 4: Прогнать тест — проходит** (та же команда, с миграцией в начале, как в шапке `payroll-kpi.sql`). Ожидается без ERROR.

- [ ] **Step 5: Точечно дописать `src/types/database.ts`, `pnpm exec tsc --noEmit` — без новых ошибок.**

- [ ] **Step 6: Commit** — `git add supabase/migrations/454_* supabase/tests/role-permissions-own.sql src/types/database.ts && git commit -m "Права: своя зарплата и свои допродажи — настоящие права, шаблон у должности (454)"`

---

### Task 2: Раскладка прав как в меню — `permission-modules.ts`

**Files:**
- Modify: `src/app/(dashboard)/people/roles/[roleId]/_components/permission-modules.ts` (переписать)
- Modify: `src/app/(dashboard)/people/roles/[roleId]/_components/permission-modules.test.mts`

**Interfaces:**
- Produces:
  ```ts
  export type LevelId = "own" | "view" | "work" | "full";
  export type PermissionLevel = { id: LevelId; label: string; description: string; codes: readonly string[] };
  export type PermissionSubsectionDef = {
    id: string; label: string; icon: LucideIcon;
    levels: readonly PermissionLevel[];   // кумулятивные, по возрастанию; [] — только связанная строка
    floor?: boolean;                      // нижний уровень «Своё» без кодов, «Нет» в списке нет
    toggle?: boolean;                     // один уровень → переключатель
    note?: string;                        // серая строка «Открывается правом …»
  };
  export type PermissionGroupDef = { id: string; label: string; icon: LucideIcon; subsections: readonly PermissionSubsectionDef[] };
  export const PERMISSION_GROUPS: readonly PermissionGroupDef[];
  export const PERMISSION_SUBSECTIONS: readonly PermissionSubsectionDef[];
  export const LEVEL_LABELS: Record<LevelId | "none" | "custom", string>;
  export function subsectionCodes(s: PermissionSubsectionDef): ReadonlySet<string>;
  export function detectLevel(s: PermissionSubsectionDef, granted: ReadonlySet<string>, available?: ReadonlySet<string>): LevelId | "none" | "custom";
  export function fallbackSubsection(module: string, codes: readonly string[]): PermissionSubsectionDef; // id `module:<m>`, один уровень full
  export function codeOrder(s: PermissionSubsectionDef): Map<string, number>;
  ```
  Подраздел определяется **списком кодов в уровнях**, а не модулями БД: модули `people`, `org`, `finance`, `sales` делятся между подразделами.

- [ ] **Step 1: Обновить тесты.**
  - `DB_PERMISSIONS`: добавить `payroll.view_own`, `sales.view_own_upsells` и `"workstation": ["workstation.access"]` с комментарием «из ветки `claude/workstation-plan` (451): до её вливания подраздел скрыт, кода нет в БД».
  - Тесты:
    - «каждый код БД — ровно в одном подразделе»;
    - «id групп и подразделов уникальны»;
    - «уровни кумулятивны, последний = все коды подраздела»;
    - «порядок групп = порядок `NAV_SECTIONS` по `label`, затем «Рабочая станция»» (импорт из `src/components/shared/nav-sections.ts` относительным путём, без `@/`);
    - «у `floor` первый уровень `own` без кодов»;
    - «`toggle` — ровно один уровень»;
    - `detectLevel`: пустой набор → `none` (у `floor` → `own`), точное совпадение → id уровня, лишний код → `custom`, уровень по `available`, если кода нет в БД;
    - Review Focus 1: код `x.new` модуля `x` не попадает ни в один подраздел, а `fallbackSubsection("x", ["x.new"])` даёт `full` с ним.
  - Состав подразделов и кодов — точно по таблицам спецификации («Раскладка»).

- [ ] **Step 2: `node --test --experimental-strip-types "src/app/(dashboard)/people/roles/[roleId]/_components/permission-modules.test.mts"` — FAIL.**

- [ ] **Step 3: Переписать модуль по спецификации.**
  - Группы в порядке меню: `people` «Люди», `schedule` «График работы», `sales` «Продажи», `org` «Организация», `finance` «Финансы», `catalog` «Номенклатура», `documents` «Документы», `crm` «CRM», `kb` «База знаний», `settings` «Настройки», `workstation` «Рабочая станция».
  - Иконки групп и подразделов — те же, что у разделов и пунктов меню в `nav-sections.ts`. Для подразделов без пункта меню («Должности и подразделения», «Смены и статистика», «Справочники и правила», «Доступ к рабочей станции») — иконки пунктов, которые они открывают (`Shield`, `Receipt`, `Tags`, `MonitorSmartphone`).
  - `floor` — у «Расписания» и «Задач». `toggle` — у «Доступ к рабочей станции» (уровень `full`, подпись «Доступ»).
  - `note` у «Допродаж»: «Допродажи команды — с уровнем «Смены и статистика: Просмотр»». У «Приходных накладных»: «Открывается правом «Финансы → Операции: Просмотр»». У «Списаний»: «Открывается правом «Акты инвентаризации: Своё»».
  - Описания уровней — одна-две строки на подраздел, на языке пользователя. Описание `own` у «Расписания»: «Видит опубликованный график команды и свои смены». У «Задач»: «Видит и выполняет свои задачи».

- [ ] **Step 4: Тот же запуск — PASS.**

- [ ] **Step 5: Commit** — `git commit -m "Права: раскладка как в меню, единая шкала уровней"`

---

### Task 3: Шаблоны прав — `permission-templates.ts`

**Files:**
- Create: `src/app/(dashboard)/people/roles/[roleId]/_components/permission-templates.ts`
- Create: `src/app/(dashboard)/people/roles/[roleId]/_components/permission-templates.test.mts`

**Interfaces:**
- Consumes: `PERMISSION_SUBSECTIONS`, `LevelId`, `detectLevel` (задача 2).
- Produces:
  ```ts
  export type TemplateId = "employee" | "hostess" | "senior" | "manager" | "accountant";
  export type PermissionTemplate = { id: TemplateId; label: string; description: string; levels: Readonly<Record<string, LevelId>> }; // id подраздела → уровень
  export const PERMISSION_TEMPLATES: readonly PermissionTemplate[];
  export const DEFAULT_TEMPLATE_ID: TemplateId; // "employee"
  export function templateCodes(id: TemplateId, available: ReadonlySet<string>): Set<string>;
  export function templateDiff(id: TemplateId, granted: ReadonlySet<string>, available: ReadonlySet<string>): string[]; // id расходящихся подразделов
  ```

- [ ] **Step 1: Тесты.**
  - Каждый ключ `levels` — существующий подраздел, а уровень в нём есть.
  - `templateCodes("employee", all)` содержит `payroll.view_own`, `sales.view_own_upsells`, `inventory.fill_assigned_documents`, `kb.view_pages` и не содержит `payroll.view`, `sales.view_shifts`.
  - «Хостес» ⊇ «Сотрудник» + `crm.manage_reservations`, `crm.manage_guests`, `workstation.access`.
  - Review Focus 2: `templateCodes("hostess", available без workstation.access)` без него и без ошибки.
  - `templateDiff(id, templateCodes(id, a), a)` → `[]`, а снятие `kb.view_pages` → `["kb"]` (id подраздела базы знаний).
  - Состав пяти шаблонов — по таблице «Шаблоны» спецификации.

- [ ] **Step 2: `node --test … permission-templates.test.mts` — FAIL.**
- [ ] **Step 3: Реализовать.** Подразделы с `floor` в шаблоне не указываются: «Своё» у них и так. Подписи: «Сотрудник», «Хостес», «Старший смены», «Управляющий», «Бухгалтер». Описание — одна строка.
- [ ] **Step 4: PASS.**
- [ ] **Step 5: Commit** — `git commit -m "Права: шаблоны должностей"`

---

### Task 4: Вкладка «Права доступа» — вариант А, панель отдельных прав, полоса шаблона

**Files:**
- Modify: `src/app/(dashboard)/people/roles/actions.ts` — `applyRoleTemplate`, выбор `permission_template` в `getRolePermissionStates`
- Rewrite: `src/app/(dashboard)/people/roles/[roleId]/_components/permission-section.tsx` → строка подраздела
- Create: `src/app/(dashboard)/people/roles/[roleId]/_components/permission-sheet.tsx`
- Modify: `src/app/(dashboard)/people/roles/[roleId]/_components/role-permissions-tab.tsx`
- Modify: `src/app/(dashboard)/people/roles/[roleId]/page.tsx`, `role-detail-page.tsx` — прокинуть `permissionTemplate`

**Interfaces:**
- Consumes: задачи 2–3.
- Produces: `applyRoleTemplate(roleId: string, templateId: TemplateId): Promise<ActionResult<void>>` — выставляет роли **ровно** `templateCodes(templateId, коды БД)`: снимает остальные, пишет `roles.permission_template`. Проверка `people.manage_roles`, как в `setRolePermissions`. Одна запись журнала `people.role.template_applied` с фразой в `src/lib/audit/format.tsx` («применил шаблон «…» к должности «…»»). Обновление роли — с `.select("id")` и отказом при пустом результате.

- [ ] **Step 1: Server action `applyRoleTemplate`.** Переиспользовать запись из `setRolePermissions` (вынести общий внутренний помощник, не копировать). Обернуть в `actionResult(…, "Не удалось применить шаблон")`.
- [ ] **Step 2: Строка подраздела (`PermissionRow`)** по варианту А:
  - иконка 28px: цветная при доступе (`bg-brand/10 text-brand`, как сейчас), иначе `bg-muted`;
  - название и под ним одна строка описания текущего уровня — только при доступе;
  - справа кнопка уровня с `Popover` (как сейчас) или `Switch` у `toggle`, затем icon-кнопка «Настроить вручную» (`SlidersHorizontal`, `aria-label`);
  - «Свой набор» — кнопка «Свой набор» и метка «свой набор · N из M»;
  - `note` — серая строка без кнопок;
  - `floor` — в списке нет «Нет доступа»;
  - на мобильном кнопка уровня переносится под название.
- [ ] **Step 3: `PermissionSheet`** — `Sheet` справа (снизу на мобильном): заголовок подраздела, галочки по уровням (подзаголовок — название уровня), коды вне уровней — «Прочее». Переключение — существующий `onToggle`.
- [ ] **Step 4: `RolePermissionsTab`.**
  - Полоса шаблона: `Select` шаблонов + «Не выбран». Метка «изменён: N подразделов» по `templateDiff`, ссылка «Вернуть как в шаблоне».
  - Смена шаблона и возврат идут через `useConfirm()`: тон `warning`, «Права должности заменятся правами шаблона «…»».
  - Карточки групп (`ProfileSection`) со сводкой «N из M открыты». Группа без единого открытого подраздела по умолчанию свёрнута.
  - Поиск — как сейчас, по подписям прав и подразделов. Подразделы без кодов в БД скрыты (кроме строк с `note` без уровней).
  - Подраздел «Другое» — через `fallbackSubsection`.
- [ ] **Step 5: Проверить вживую** (dev-сервер через Bash в фоне, адрес `127.0.0.1`, memory `local_stand_use_127`). Сценарии на должности «Официант» из сида:
  - выбрать шаблон «Сотрудник» → у «Зарплаты» «Своё», метки «изменён» нет;
  - снять одну галочку в панели → «Свой набор» и «изменён: 1»;
  - «Вернуть как в шаблоне» → метка ушла;
  - ширина 375px — без горизонтального переполнения.

  Снимки — пользователю.
- [ ] **Step 6: `pnpm exec tsc --noEmit && pnpm lint` — чисто. Commit** — `git commit -m "Права: вкладка по варианту А — разделы как в меню, панель прав, шаблон"`

---

### Task 5: Создание должности по шаблону

**Files:**
- Modify: `src/app/(dashboard)/people/roles/actions.ts` — `createRole` принимает `templateId?: TemplateId | null`
- Modify: `src/app/(dashboard)/people/roles/_components/roles-client.tsx:150-210, 630-669`

**Interfaces:**
- Consumes: `applyRoleTemplate` (задача 4), `PERMISSION_TEMPLATES`, `DEFAULT_TEMPLATE_ID`.

- [ ] **Step 1: Поле «Права».** `Select`: шаблоны (по умолчанию «Сотрудник»), «Без прав», «Скопировать с должности…». Последний вариант показывает нынешний выбор должности-источника.
- [ ] **Step 2: `createRole`.** При `templateId` после вставки вызывает внутренний помощник шаблона. Сбой — `warning`, как у копирования. `templateId` и `copyFromRoleId` взаимоисключающие: `copyFromRoleId` побеждает.
- [ ] **Step 3: Проверить вживую:** новая должность «Тест» по умолчанию → вкладка прав показывает шаблон «Сотрудник» без метки «изменён». «Без прав» → всё «Нет», кроме «Своего» у расписания и задач.
- [ ] **Step 4: tsc + lint, commit** — `git commit -m "Должности: создание по шаблону прав"`

---

### Task 6: Своя зарплата по праву — меню, страница, главная

**Files:**
- Modify: `src/components/shared/nav-sections.ts` — «Зарплата»: `permissions: ["payroll.view_own", "payroll.view"]`
- Modify: `src/app/(dashboard)/people/payroll/page.tsx` — без обоих прав экран «нет доступа»
- Modify: `src/app/(dashboard)/dashboard/page.tsx` — `MyAccruedBlock` только при `perms.has("payroll.view_own")`
- Test: `src/components/shared/nav-sections.test.mts`

- [ ] **Step 1: Тест в `nav-sections.test.mts`:** `navItemVisible(зарплата, new Set(), "custom_waiter") === false`, с `payroll.view_own` — `true`.
- [ ] **Step 2: FAIL → правка `nav-sections.ts` → PASS.**
- [ ] **Step 3: Страница.** Без `payroll.view` и `payroll.view_own` — `EmptyState` в `PageFrame` с текстом «Нет доступа к зарплате», как у других разделов (образец — `SalesNoAccess`). Данные не грузить.
- [ ] **Step 4: Главная.** Без `payroll.view_own` блок «Начислено за месяц» не рендерится и `loadMyAccrued` не вызывается.
- [ ] **Step 5: Вживую:** снять «Зарплата: Своё» у «Официанта», войти `waiter@test.com` → пункта нет, `/people/payroll` — «Нет доступа к зарплате», на главной нет начислений. Вернуть право.
- [ ] **Step 6: Commit** — `git commit -m "Зарплата: своя — по праву «Видит свою зарплату»"`

---

### Task 7: Свои допродажи

**Files:**
- Create: `src/lib/sales/my-upsells.ts`, `src/lib/sales/my-upsells.test.mts`
- Modify: `src/app/(dashboard)/sales/additional/actions.ts` — `loadMyUpsells`, `scope()` пускает своё право без `view_shifts`
- Create: `src/app/(dashboard)/sales/additional/my-upsells.tsx`
- Modify: `src/app/(dashboard)/sales/additional/page.tsx`, `src/components/shared/nav-sections.ts` («Допродажи»: `permissions: ["sales.view_own_upsells", "sales.view_shifts"]`)

**Interfaces:**
- Consumes: RPC `sales_my_upsells(p_month date)` (задача 1).
- Produces:
  ```ts
  // src/lib/sales/my-upsells.ts
  export type MyUpsellRow = { business_date: string; amount: number | null; known: boolean };
  export type MyUpsellsSummary = { days: { date: string; amount: number | null }[]; total: number; unknownDays: number };
  export function summarizeMyUpsells(rows: MyUpsellRow[]): MyUpsellsSummary;
  // actions.ts
  export async function loadMyUpsells(month: string): Promise<ActionResult<{ month: string } & MyUpsellsSummary>>;
  ```

- [ ] **Step 1: Тесты `summarizeMyUpsells`.**
  - Дни по возрастанию даты; `total` — сумма известных с округлением до копеек (`[{amount: 150.1}, {amount: 49.9}]` → `200`).
  - Review Focus 5: строка `known: false` → `amount: null` в днях, `unknownDays: 1`, в `total` не входит.
  - Пустой вход → `{ days: [], total: 0, unknownDays: 0 }`.
- [ ] **Step 2: FAIL → реализовать → PASS.**
- [ ] **Step 3: `loadMyUpsells`** через `actionResult(…, "Не удалось загрузить допродажи")`. Месяц проверяется той же регуляркой, что в `loadUpsellRankingImpl`. `scope("sales.view_own_upsells")` больше не требует `sales.view_shifts`; остальные вызовы `scope` сохраняют требование.
- [ ] **Step 4: Экран `MyUpsells`.**
  - Переключатель месяца — как на текущем экране допродаж.
  - Итог за месяц — `MetricStrip`, «Прибавка за допродажи».
  - Ниже список дней: дата и сумма, для `null` — «не посчитано».
  - Пустое состояние: «В этом месяце прибавки за допродажи нет».
  - Ни выручки, ни рейтинга, ни чужих сумм.
- [ ] **Step 5: `page.tsx`.** `view_shifts` → нынешний экран. Иначе `view_own_upsells` → `MyUpsells`. Иначе `SalesNoAccess`. Тест меню: только с `sales.view_own_upsells` пункт «Допродажи» виден, «Смены» и «Статистика» — нет.
- [ ] **Step 6: Вживую** под `waiter@test.com` (только своё право): видны только его суммы, запросов к `sales_days` нет (вкладка Network).
- [ ] **Step 7: Commit** — `git commit -m "Допродажи: экран «Свои допродажи» — только своя прибавка"`

---

### Task 8: Меню — старые `roles`, «Задачи»

**Files:**
- Modify: `src/components/shared/nav-sections.ts:296,303,310,328,343` — убрать `roles` у «Ингредиентов», «Блюд», «Полуфабрикатов», «Актов инвентаризации», «Списаний»; «Задачи» (`:155`) — добавить `schedule.review`
- Modify: `src/app/(dashboard)/schedule/tasks/page.tsx:16-21` — `schedule.review` в списке допуска
- Test: `src/components/shared/nav-sections.test.mts`

- [ ] **Step 1: Тесты:** у `NAV_SECTIONS` ни у одного пункта нет `roles`; пункт «Задачи» виден с одним `schedule.review`.
- [ ] **Step 2: FAIL → правка → PASS.** Проверить, что проверяющий на `/schedule/tasks` видит чек-листы на проверку. Если экран рассчитан только на создателей — оставить редирект и вернуть пункт к прежнему списку, записав причину в отчёт задачи.
- [ ] **Step 3: Commit** — `git commit -m "Меню: без допуска по коду должности, «Задачи» для проверяющих"`

---

### Task 9: Справка

**Files:**
- Modify: `docs/handbook/people/roles.md`, `docs/handbook/people/payroll.md`, справка допродаж в `docs/handbook/` (найти `grep -rl "Допродаж" docs/handbook`)
- Modify: `src/app/(dashboard)/people/roles/_components/roles-help.tsx`, `src/app/(dashboard)/sales/additional/additional-help.tsx`

- [ ] **Step 1: `roles.md` и `roles-help.tsx`:**
  - разделы как в меню, уровни Нет · Своё · Просмотр · Работа · Полный;
  - шаблоны и метка «изменён», «Свой набор» и панель отдельных прав;
  - рабочая станция;
  - что «Своё» у расписания и задач есть всегда.

  Язык пользователя: без названий прав, таблиц и функций.
- [ ] **Step 2: `payroll.md`** — своя зарплата видна только с «Зарплата: Своё». **Допродажи** — экран «Свои допродажи».
- [ ] **Step 3: Commit** — `git commit -m "Справка: права должности, шаблоны, своя зарплата и допродажи"`

---

## После задач

- Полный прогон: `pnpm exec tsc --noEmit`, `pnpm lint`, `node --test --experimental-strip-types "src/**/*.test.mts"`, SQL-тест задачи 1.
- PR в `main` (`--base main`). В описании:
  - порядок выкатки: миграция 454 через SSH до деплоя приложения;
  - до деплоя старая вкладка покажет у «Зарплаты» и «Продаж» «Свой набор» — это ожидаемо;
  - пересечение с `claude/workstation-plan`: кто вливается вторым, переносит раздел станции.
- Не мержить без команды Павла.
