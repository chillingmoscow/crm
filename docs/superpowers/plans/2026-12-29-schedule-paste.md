# График из сообщения: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** вставленный текст графика превращается в черновики смен по шаблонам после проверки человеком.

**Architecture:** чистый модуль чтения ответа модели → чистый модуль сопоставления (даты, люди, смены) → два server action → панель `EditDrawer` в три шага. База не меняется.

**Tech Stack:** Next 15 server actions, DeepSeek через `getDeepseekClient`, `node:test`.

**Spec:** docs/superpowers/specs/2026-12-29-schedule-paste-design.md

## Global Constraints

- Тексты по-русски; ошибки действий — через `actionResult`.
- В DeepSeek уходит только текст сообщения.
- Смены создаёт только `schedule_create_template_slot`.
- `EditDrawer` 520px, `EmployeePicker`, `OptionSelect`; телефон 375px без горизонтальной прокрутки.

## Review Focus

- Список через границу месяцев без месяца («30, 31, 1, 2») → декабрь и январь (Task 2).
- Два человека с одним именем → не угадываем молча (Task 2).
- Повторное «Создать» после обрыва → двойных смен нет: занятый слот отвергает база, панель показывает «Уже в графике» (Task 2).
- Модель пропустила строку или имя → видно в панели (Task 1).
- 31 июня после смены месяца → строка без даты, не создаётся (Task 2).

### Task 1: чтение ответа модели

**Files:** Create `src/lib/schedule/roster-text.ts`; Test `src/lib/schedule/roster-text.test.mts`

**Interfaces — Produces:** `ROSTER_PROMPT: string`; `type RosterDay = { day; month: number|null; weekday: number|null; people: string[]; notes: string[] }`; `readRosterReply(reply: string, text: string): { days: RosterDay[]; unread: string[] }` (бросает «Не удалось прочитать график…», если дней нет).

- [ ] Тесты: три сообщения владельца читаются; выдуманное имя отброшено с пометкой; пропущенное имя строки — пометка; пропущенная строка — в `unread`; мусорный ответ — русская ошибка.
- [ ] Реализация, тесты зелёные, коммит.

### Task 2: даты, люди, смены

**Files:** Create `src/lib/schedule/roster-plan.ts`; Test `src/lib/schedule/roster-plan.test.mts`

**Interfaces — Produces:** `dateRoster(days, today, monthShift?)`, `matchPerson(name, people, familiar)`, `templateGroups(templates)`, `guessGroup(...)`, `autoCells(...)`, `cellState(...)`, `missingDays(dates)`.

- [ ] Тесты на каждую строку таблицы спеки и на Review Focus.
- [ ] Реализация, тесты зелёные, коммит.

### Task 3: действия

**Files:** Create `src/app/(dashboard)/schedule/roster-actions.ts`

**Interfaces — Produces:** `readRoster(text)`, `createRosterShifts(slots): ActionResult<{ created: string[]; failed: { date; template_id; error }[] }>`.

- [ ] Права `schedule.view_all` + `shift_create` + `shift_assign` проверяются до вызова модели; текст до 6000 знаков; до 124 смен за раз.
- [ ] Коммит.

### Task 4: панель и вход

**Files:** Create `_components/roster-drawer.tsx`; Modify `schedule-client.tsx` («Добавить»), `employee-picker.tsx` (`compact`)

- [ ] Шаги «Сообщение → Проверка → Готово», черновик текста переживает выкатку, проверка на 1440 и 375.
- [ ] Коммит.

### Task 5: справка и проверки

- [ ] `docs/handbook/schedule/index.md`, `schedule-help.tsx`; `tsc`, `lint`, тесты; PR в main.
