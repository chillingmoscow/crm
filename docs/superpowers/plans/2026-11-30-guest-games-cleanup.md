# Гости: игры в «Предпочтениях», удаление отметок Notion, уборка разбора дублей — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** после переноса из Notion (PR #843) убрать временный «Разбор дублей» и инструменты
переноса, сделать «Настольные игры» и «Игры PlayStation» обычными полями анкеты с
возможностью добавлять новые варианты, а остальные отметки «Из Notion» — удаляемыми.

**Architecture:** одна миграция 462 (схема `private`, SECURITY DEFINER, как модуль гостей) и
правки интерфейса гостя. Решения владельца (30.11.2026) — в разделе ниже.

**Spec:** `docs/superpowers/specs/2026-11-30-guest-aggregation-design.md` (этап 1 выполнен,
перенос на проде) + решения владельца ниже.

## Решения владельца (30.11.2026)

- Оставшиеся пары разбора не разбираем: гости остаются раздельными, уточнят при следующем
  визите. Экран «Разбор дублей» и его данные убираем целиком.
- Инструменты переноса из Notion (скрипты, планировщик, сервисные функции) убираем — перенос
  выполнен, Notion закрывается.
- «Настольные игры» и «Игры PlayStation» — поля анкеты во вкладке «Предпочтения», сотрудник
  заполняет руками; **должна быть возможность добавлять новые варианты**. Значения из Notion
  переносятся в эти поля и уходят из блока «Из Notion».
- Остальные отметки «Из Notion» (крепость, миксы, любит / не любит, фрукты, премиум, любимые
  зоны, время посещения) — временные, только чтение, но сотрудник может удалить устаревшее
  значение или строку. Позже блок уйдёт: зоны и время — из чеков, кальянное — из бота.

## Global Constraints

- Миграция — `supabase/migrations/462_crm_guest_games_cleanup.sql` (main заканчивается на 461,
  открытый PR #732 занимает 457; перед PR перепроверить).
- `create or replace` — тело из последней версии: `crm_guest_merge_core` — 460,
  `crm_guest_detail` — 461, `crm_validate_guest_patch` — 441, `crm_guest_notion_prefs` — 461,
  `crm_guest_command` — 431 (если трогать). `set search_path=''` везде.
- Права: revoke/grant как у соседних функций + проверка `has_function_privilege` в миграции.
- Тексты ошибок — по-русски. Журнал — одна строка `audit_logs` на команду, подписи — в
  `src/lib/audit/guests.tsx`, категории — `action-categories.ts`.
- Server actions — `actionResult`/`unwrapAction`. UI — `docs/design-system.md`.
- Справка: `docs/handbook/crm/guests.md` + `guests-help.tsx`.
- Локальная база общая с другими сессиями: без `pnpm db:reset`.

---

### Task 1: Миграция 462 и SQL-тесты

**Files:** Create `supabase/migrations/462_crm_guest_games_cleanup.sql`; Modify `supabase/tests/guest-merge.sql`; Modify `src/lib/audit/guests.tsx`, `src/lib/audit/action-categories.ts` (+ тест), `src/lib/guests/types.ts` (подписи истории).

**Interfaces (Produces):**
- Убрано: таблица `private.crm_guest_dup_reviews`; функции `public.crm_guest_dup_list`,
  `public.crm_guest_dup_decide`, `public.crm_guest_dup_count`, `private.crm_guest_dup_seed_phones`,
  `private.crm_guest_dup_seed_account`, `public.crm_guest_import_notion`,
  `public.crm_guest_import_snapshot`, `private.crm_iso_ts`. `private.crm_guest_merge_core`
  пересоздаётся из 460 без шага перевода пар. `public.crm_guest_merge` остаётся.
- Анкета: ключи `boardGames` и `consoleGames` в `local_data` — списки строк (≤ 50 значений по
  ≤ 100 знаков, trim, без пустых и повторов); `crm_validate_guest_patch` их принимает;
  `crm_guest_projection` прячет их без права на подробности (как остальную анкету);
  `private.crm_guest_merge_data` объединяет их как списки.
- Перенос значений: для каждого гостя значения «Настольные игры» / «Игры PlayStation» из всех
  его источников Notion (`data->'fields'` и `data->'duplicates'[].fields`) — в `boardGames` /
  `consoleGames` (объединение с уже записанным, порядок сохранить); строка истории
  `notion_games_moved` не нужна — массовый перенос пишет одну строку журнала.
- `private.crm_guest_notion_prefs` больше не отдаёт «Настольные игры» и «Игры PlayStation».
- `public.crm_guest_option_values(p_venue uuid, p_key text) returns jsonb` — `p_key in
  ('boardGames','consoleGames')`; отдаёт отсортированный список различных значений этого поля у
  живых гостей аккаунта (для подсказок при выборе; новые варианты появляются, как только их
  записали гостю). Доступ — как у карточки с подробностями.
- `public.crm_guest_notion_pref_remove(p_venue uuid, p_guest uuid, p_key text, p_value text)
  returns jsonb` — убирает значение `p_value` (или всю строку, если `p_value` null) ключа
  `p_key` из всех источников Notion гостя (`fields` и `duplicates[].fields`). `p_key` — один из
  7 оставшихся ключей блока. Право — менять гостей + подробности. История гостя
  `notion_pref_removed` (reason: «<ключ>: <значение>»), журнал `crm.guest.notion_pref_removed`.
  Ответ `{removed: n}`; повтор безопасен.

- [ ] SQL-тесты в `guest-merge.sql`: убрать блоки разбора дублей и переноса; добавить
  `games: validate` (≤50, дубли и пробелы), `games: moved from notion` (гость с источником
  Notion с «Настольные игры» → `boardGames`, в notionPrefs ключа нет), `games: option values`,
  `notion pref remove` (значение, вся строка, без права — отказ, повтор), `merge core without
  pairs` (слияние работает после удаления таблицы).
- [ ] RED → миграция → GREEN; `guest-account-scope.sql` — регрессия.
- [ ] Commit.

### Task 2: Интерфейс и уборка

**Files:** Delete `src/app/(dashboard)/crm/guests/duplicates/**`, `scripts/export-guests-notion.mjs`,
`scripts/import-guests-notion.mjs`, `src/lib/guests/{notion-import,notion-page,merge-rules}.ts`
и их тесты; Modify `src/app/(dashboard)/crm/guests/{actions.ts,guests-client.tsx,page.tsx,guests-help.tsx}`,
`src/app/(dashboard)/crm/guests/[id]/_components/guest-preferences-tab.tsx` (и форма гостя),
`src/lib/guests/types.ts`, `.env.local.example` (убрать `NOTION_TOKEN`), `docs/handbook/crm/guests.md`,
`docs/design-system.md` (если описывает экран разбора).

- [ ] Убрать кнопку «Разбор дублей», экран, действия, типы, справку.
- [ ] Во вкладке «Предпочтения» — раздел «Игры» с полями «Настольные игры» и «Игры
  PlayStation»: выбор нескольких значений из подсказок (`crm_guest_option_values`) и
  добавление нового варианта вводом текста («Добавить «…»»). Правка — через общую форму гостя и
  полосу «Сохранить», как остальная анкета; без права менять — только чтение (чипы).
  Использовать существующий в проекте компонент выбора с добавлением, если он есть; не
  выдумывать стиль.
- [ ] Блок «Из Notion»: у каждого значения — крестик (и у строки — «убрать строку», если
  значений несколько), только с правом менять гостей. Одно значение убирается сразу (с
  тостом), строка целиком — после `useConfirm` с тоном удаления. После действия данные
  перечитываются серверным действием. Пустой блок не показывается.
- [ ] Справка: убрать «Разбор дублей» и «Перенос из Notion» (оставить одну фразу, что гости
  перенесены из Notion 30.11.2026 и отметки оттуда временные), описать «Игры» и удаление
  отметок.
- [ ] tsc, lint, `node --test` гостей и журнала, проверка в браузере на 127.0.0.1.
- [ ] Commit.
