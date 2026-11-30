# Этап 1: слияние гостей, перенос из Notion, «Разбор дублей» — план

> **Номера миграций после перенумерации (30.11.2026):** 451 → 458 (`crm_guest_merge`), 452 → 459 (`crm_guest_since`), 454 → 460 (`crm_guest_dup_reviews`), 455 → 461 (`crm_guest_import_notion`). Ниже в тексте — старые номера.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** в CRM появляется слияние двух гостей, все 4 652 карточки Notion «CRM» переносятся
к нам с датой создания и автосклейкой по «имя + 10 цифр телефона», спорные пары
разбирает владелец на временном экране «Разбор дублей».

**Architecture:** вся запись — SECURITY DEFINER функции в Postgres (как остальной модуль
гостей, таблицы в схеме `private`). Правила «совпадают ли имена» и «как склеить анкеты»
живут в двух зеркальных местах: SQL (слияние в базе) и чистый TS-модуль (план переноса в
скрипте) — с одинаковыми тестовыми случаями. Перенос — два скрипта: выгрузка Notion в файл
вне git и план/применение через сервисную RPC.

**Tech Stack:** Supabase Postgres (plpgsql), Next.js 15 server actions, `node:test`,
Notion REST API (`/v1/data_sources/{id}/query`), `@supabase/supabase-js` (service role).

**Spec:** `docs/superpowers/specs/2026-11-30-guest-aggregation-design.md` (раздел «Этап 1»).

## Global Constraints

- Номер миграции — следующий после последней в `origin/main` на момент PR (сейчас последняя
  450 → план использует 451–454; перед PR перепроверить `git ls-tree origin/main supabase/migrations | tail`).
- Каждая `create or replace function` в `public`/`private` — с `set search_path=''` (как модуль
  гостей) и телом из **последней** версии в main и открытых PR (`git grep -l "function public.<имя>" origin/main -- supabase/migrations`).
- Тексты `raise exception` — по-русски, без телефонов и имён в техническом виде.
- Функции только для сервера (`crm_guest_import_*`) — `revoke … from public, anon, authenticated`
  и проверка `has_function_privilege` → `raise exception` в той же миграции (образец 360/361).
- Журнал: одна строка `audit_logs` на команду (слияние, решение по паре, пакет переноса), код
  `crm.guest.<глагол>`, подпись — в `src/lib/audit/guests.tsx`.
- Server actions из браузера — через `actionResult(fn, "<русский fallback>")`, клиент — `unwrapAction`.
- Персональные данные (выгрузка Notion, фото, манифест) — вне git, `mode 0o600`; в консоль —
  только числа.
- Имена совпадают, если после нормализации (нижний регистр, «ё»→«е», знаки кроме букв/цифр →
  пробел, лишние пробелы) все слова более короткого имени входят в более длинное; пустое имя не
  совпадает ни с чем; уменьшительные не угадываем.
- Склейка анкет: заполненное у оставляемого не перетирается; пустое (`null`, `""`, `[]`)
  берётся у второго; списки (`personality`, `hobbies`, `channels`, `benefits`, `logins`, `cars`)
  объединяются без повторов с сохранением порядка; день/месяц/год рождения — одной группой.
- Слияние запрещено, если у обоих гостей есть связь с Quick Resto в одном заведении. Текст:
  «У обоих гостей есть карта Quick Resto в этом заведении — объединить нельзя».
- Слияние и «Разбор дублей» — только владелец аккаунта (`public.is_account_owner`).
- Все гости из Notion — заведение CHILLING (передаётся скрипту как `--venue`).
- UI — по `docs/design-system.md`; подтверждение слияния — `ConfirmDialog`/`useConfirm()`.
- Справка: `docs/handbook/crm/guests.md` + `guests-help.tsx` в каждом PR с видимым изменением.

## Review Focus

1. **Транзитивная склейка в Notion:** «Иван», «Иван Петров», «Иван Сидоров» на одном номере —
   «Иван» не должен склеить Петрова с Сидоровым. Ожидание: Петров и Сидоров — разные гости,
   пара между ними в разборе. Тест — Task 7, `planNotionImport transitive`.
2. **Повторный запуск переноса** после частичного падения (часть пакетов применена). Ожидание:
   уже перенесённые карточки пропускаются, новые дописываются, дублей нет. Тест — Task 6,
   SQL-тест `import twice`.
3. **Слияние гостей, у которых есть общий знакомый и знакомство друг с другом.** Ожидание: у
   оставшегося — общий знакомый один раз, связи «сам с собой» нет. Тест — Task 1, SQL `merge friends`.
4. **Попытка восстановить слитого гостя** из архива. Ожидание: понятный отказ по-русски. Тест —
   Task 1, SQL `restore merged`.
5. **Номер в Notion не телефон** (подпись, «нет», 7 цифр, «+7 (999) 000-00-00 жена»). Ожидание:
   первый настоящий номер берётся по `toE164`, мусор — карточка без ключа и без склейки. Тест —
   Task 2, `phoneKey junk`.

---

## PR 1 — слияние и «с нами с»

### Task 1: Миграция 451 — источники гостя и слияние

**Files:**
- Create: `supabase/migrations/451_crm_guest_merge.sql`
- Create: `supabase/tests/guest-merge.sql`
- Modify: `src/lib/audit/guests.tsx` (подпись `merged`)

**Interfaces:**
- Produces (SQL):
  - таблица `private.crm_guest_origins(account_id uuid, guest_id uuid, source text check in ('glide','notion','bot'), external_id text, source_created_at timestamptz, source_updated_at timestamptz, data jsonb not null default '{}', created_at timestamptz default now())`, PK `(account_id, source, external_id)`, FK `(account_id, guest_id) → crm_guests(account_id, id) on delete cascade`, индекс `(account_id, guest_id)`; RLS on, revoke от `public, anon, authenticated, service_role`. Заполняется из `crm_guests.legacy_id` (`source='glide'`, `source_created_at=null`).
  - колонка `private.crm_guests.merged_into uuid` (FK `(account_id, merged_into) → crm_guests(account_id,id) on delete set null(merged_into)`, индекс).
  - `private.crm_guest_merge_data(keep jsonb, other jsonb) returns jsonb` — правило склейки анкеты (Global Constraints) для ключей `local_data`.
  - `private.crm_guest_merge_core(a uuid, v uuid, p_keep uuid, p_drop uuid, p_actor uuid, p_reason text) returns void` — сам перенос; вызывается и из `crm_guest_merge`, и из решения по паре (Task 6).
  - `public.crm_guest_merge(p_venue uuid, p_keep uuid, p_drop uuid, p_request uuid) returns jsonb` → `{"id": keep, "revision": n}`; только владелец; повтор с тем же `p_request` возвращает тот же ответ (через `crm_guest_requests`).
  - триггер `before update on private.crm_guests`: `old.merged_into is not null and new.archived_at is null` → `raise exception 'Гость объединён с другой карточкой — восстановить нельзя'`.
  - события истории `merged_from` (у оставшегося, `before_data` = анкета второго) и `merged_into` (у второго); журнал `crm.guest.merged`, `details: {name, mergedId, mergedName}`.

`crm_guest_merge_core` переносит на `p_keep`: `public.reservations.guest_id`,
`private.crm_guest_links` (с проверкой «одно заведение»), `crm_guest_notes`, `crm_guest_friends`
(пары с `p_drop` → пары с `p_keep`, `on conflict do nothing`, без пары keep–keep),
`crm_guest_origins`, `crm_guest_events.guest_id`; `local_data` — `crm_guest_merge_data`;
`logins`/`cars` — объединение, `face_id` — OR, `rules_ack_at` — более ранний; второй гость —
`archived_at=now()`, `merged_into=p_keep`, `phone_key=null`; затем
`private.crm_guest_set_key(p_keep, v, false, true)`. Блокировки: `crm_guest_phone_lock(a, null)`
затем строки обоих гостей `for update` в порядке id. Отказы: гость не найден/в архиве,
`p_keep = p_drop`, разные аккаунты.

- [ ] **Step 1: SQL-тест** `supabase/tests/guest-merge.sql` (в стиле `guest-account-scope.sql`: `begin; … rollback;`, проверки через `do $$ … if … then raise exception … end if; $$`). Случаи:
  - `merge basic`: у keep имя «Иван Петров» и пустой `work`, у drop `work='Яндекс'`, `hobbies=['Кино']`, у keep `hobbies=['Футбол']` → у keep `work='Яндекс'`, `hobbies=['Футбол','Кино']`, имя «Иван Петров»; drop: `archived_at` не null, `merged_into=keep`.
  - `merge moves`: резерв, заметка, связь QR (другое заведение), событие drop → у keep.
  - `merge friends`: keep–X, drop–X, keep–drop → после: ровно одна пара keep–X, пары keep–keep нет.
  - `merge qr same venue`: у обоих связь в одном заведении → исключение с текстом из Global Constraints.
  - `restore merged`: `crm_guest_command(...,'restore',drop,...)` → исключение «Гость объединён с другой карточкой — восстановить нельзя».
  - `merge phone key`: у keep `phone_key` null (был конфликт), у drop ключ «9161234567» → после слияния у keep `phone_key='9161234567'`.
  - `merge owner only`: под не-владельцем (`set local request.jwt.claims`) → исключение.
  - `merge history`: у keep есть `merged_from`, у drop `merged_into`; в `audit_logs` одна строка `crm.guest.merged`.
- [ ] **Step 2: Прогнать — падает**
  Run: `pnpm db:reset && docker exec -i supabase_db_crm psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/guest-merge.sql`
  Expected: ошибка «function public.crm_guest_merge does not exist». (Локальная база общая между сессиями — перед тестом убедиться, что свои функции на месте.)
- [ ] **Step 3: Написать миграцию 451** по Interfaces выше; grant `execute` на `crm_guest_merge` для `authenticated`, остальное — revoke.
- [ ] **Step 4: Прогнать тест — проходит** (та же команда, без ошибок).
- [ ] **Step 5: Подпись журнала** — в `labels` `src/lib/audit/guests.tsx`: `merged: "объединил(а) карточки гостей"`; в `buildDetails` — строка «Объединён с «{mergedName}»» при `details.mergedName`.
- [ ] **Step 6:** `pnpm exec tsc --noEmit && pnpm lint` — без ошибок.
- [ ] **Step 7: Commit** `git commit -m "Гости: слияние карточек и источники гостя (451)"`

### Task 2: Правила имён и склейки — TS-зеркало

**Files:**
- Create: `src/lib/guests/merge-rules.ts`
- Test: `src/lib/guests/merge-rules.test.mts`

**Interfaces:**
- Produces:
  - `normalizeNameTokens(name: string | null | undefined): string[]`
  - `namesMatch(a: string | null | undefined, b: string | null | undefined): boolean`
  - `mergeGuestData(keep: Record<string, unknown>, other: Record<string, unknown>): Record<string, unknown>` — то же правило, что `private.crm_guest_merge_data`.
  - `phoneKey(raw: string | null | undefined): string | null` — первый номер в тексте через `toE164` из `./options.ts` (по строкам/запятым), 10 цифр без `+7`.
  - Модуль без импортов через `@/` (его импортирует скрипт под `--experimental-strip-types`).

- [ ] **Step 1: Тесты**
```ts
test("namesMatch", () => {
  assert.equal(namesMatch("Иван", "Иван Петров"), true);
  assert.equal(namesMatch("Петров Иван", "иван  петров"), true);
  assert.equal(namesMatch("Алёна", "Алена Смирнова"), true);
  assert.equal(namesMatch("Иван", "Мария"), false);
  assert.equal(namesMatch("Саша", "Александр"), false);
  assert.equal(namesMatch("", "Иван"), false);
  assert.equal(namesMatch("Иван Петров", "Иван Сидоров"), false);
});
test("mergeGuestData", () => {
  assert.deepEqual(
    mergeGuestData({ name: "Иван", work: "", hobbies: ["Футбол"], day: null },
                   { name: "Ваня", work: "Яндекс", hobbies: ["Кино", "Футбол"], day: 3, month: 12, year: 1990 }),
    { name: "Иван", work: "Яндекс", hobbies: ["Футбол", "Кино"], day: 3, month: 12, year: 1990 });
  assert.deepEqual(mergeGuestData({ day: 1, month: 2 }, { day: 3, month: 4, year: 1990 }), { day: 1, month: 2 });
});
test("phoneKey junk", () => {
  assert.equal(phoneKey("+7 (916) 123-45-67 жена"), "9161234567");
  assert.equal(phoneKey("89161234567"), "9161234567");
  assert.equal(phoneKey("нет"), null);
  assert.equal(phoneKey("1234567"), null);
});
```
- [ ] **Step 2:** `node --test --experimental-strip-types src/lib/guests/merge-rules.test.mts` → FAIL (модуля нет).
- [ ] **Step 3:** Реализовать модуль.
- [ ] **Step 4:** Тот же запуск → PASS.
- [ ] **Step 5:** Дописать в `supabase/tests/guest-merge.sql` случай `merge_data mirror` — те же входы `mergeGuestData` через `private.crm_guest_merge_data` → тот же результат.
- [ ] **Step 6: Commit** `git commit -m "Гости: правила совпадения имён и склейки анкет"`

### Task 3: Миграция 452 — «С нами с» в списке и карточке

**Files:**
- Create: `supabase/migrations/452_crm_guest_since.sql`
- Modify: `src/lib/guests/types.ts` (`Guest.since: string`, `GuestDetail.origins`), `src/app/(dashboard)/crm/guests/actions.ts` (`sort` += `"since"`), `src/app/(dashboard)/crm/guests/guests-client.tsx` (столбец «С нами с», сортировка), `src/app/(dashboard)/crm/guests/[id]/_components/guest-aside.tsx` (блок «О госте»: источники и даты)
- Modify: `docs/handbook/crm/guests.md`, `src/app/(dashboard)/crm/guests/guests-help.tsx`

**Interfaces:**
- Consumes: `private.crm_guest_origins` (Task 1).
- Produces:
  - `private.crm_guest_since(g private.crm_guests) returns timestamptz` = `least(g.created_at, min(origins.source_created_at))`.
  - `crm_guest_projection` добавляет `'since'` (ISO); `crm_guest_detail` добавляет `'origins': [{source, createdAt, updatedAt}]` (с правом на подробности).
  - `crm_guest_list`: `p_sort` принимает `'since'`. Пересоздаются из версии 431 (последней).
  - TS: `Guest.since: string`; `GuestDetail.origins?: { source: "glide" | "notion" | "bot"; createdAt: string | null; updatedAt: string | null }[]`.

- [ ] **Step 1: SQL-тест** в `supabase/tests/guest-merge.sql`, случай `since`: гость создан сейчас, источник notion с `source_created_at='2022-03-01'` → `crm_guest_detail(...)->>'since'` начинается с `2022-03-01`; `crm_guest_list(..., p_sort=>'since')` ставит его первым.
- [ ] **Step 2:** Прогнать — падает (нет `since`).
- [ ] **Step 3:** Миграция 452.
- [ ] **Step 4:** Тест проходит.
- [ ] **Step 5:** UI: столбец «С нами с» (дата `dd.MM.yyyy`, по умолчанию видим, сортируемый), в сводке «О госте» — «Из Notion · карточка от 01.03.2022» / «Из Glide» / «Заведён в CRM». Справка: пункт про столбец и сортировку.
- [ ] **Step 6:** `pnpm exec tsc --noEmit && pnpm lint`; открыть `/crm/guests` на `127.0.0.1` (memory `local_stand_use_127`), проверить столбец и сортировку.
- [ ] **Step 7: Commit** `git commit -m "Гости: «С нами с» — дата первой карточки в списке и сводке"`

## PR 2 — «Разбор дублей»

### Task 4: Миграция 453 — пары на разбор

**Files:**
- Create: `supabase/migrations/453_crm_guest_dup_reviews.sql`
- Modify: `supabase/tests/guest-merge.sql`, `src/lib/audit/guests.tsx` (`dup_kept`)

**Interfaces:**
- Consumes: `private.crm_guest_merge_core` (Task 1).
- Produces:
  - таблица `private.crm_guest_dup_reviews(id uuid pk default gen_random_uuid(), account_id uuid, guest_a uuid, guest_b uuid, source text check in ('notion','phone_conflict'), status text not null default 'open' check in ('open','merged','kept'), decided_by uuid, decided_at timestamptz, created_at timestamptz default now())`, `check(guest_a<guest_b)`, `unique(account_id, guest_a, guest_b)`, композитные FK на гостей `on delete cascade`, индексы `(account_id, status)`, `(account_id, guest_b)`.
  - заполнение при миграции: каждый живой гость без `phone_key`, у которого `private.crm_guest_phone_of(id)` равен `phone_key` другого живого гостя → пара `source='phone_conflict'`.
  - `public.crm_guest_dup_list(p_venue uuid) returns jsonb` → `{"open": n, "rows": [{id, source, a: <проекция с подробностями>, b: <…>}]}` — только открытые, у которых оба гостя живые; только владелец; не больше 200 строк за раз (порядок — `created_at, id`).
  - `public.crm_guest_dup_decide(p_venue uuid, p_id uuid, p_action text /* 'merge' | 'keep' */, p_keep uuid, p_request uuid) returns jsonb` → `{"status": "merged"|"kept"}`; `merge` вызывает `crm_guest_merge_core(a, p_venue, p_keep, <другой>, auth.uid(), 'Разбор дублей')`; `p_keep` обязан быть одним из пары. После слияния открытые пары, где был слитый гость, переводятся на оставшегося (повтор пары и пара «сам с собой» — закрываются как `merged`). Журнал: `crm.guest.merged` (через core) или `crm.guest.dup_kept`.
  - `private.crm_guest_merge_core` пересоздаётся с этим переводом пар (тело — из 451).

- [ ] **Step 1: SQL-тесты** `dup seed` (конфликт телефона → одна открытая пара), `dup keep` (после `keep` пары нет в списке, `status='kept'`), `dup merge` (после `merge` пара `merged`, второй гость в архиве), `dup repoint` (пары A–B и B–C, слили B в A → открыта пара A–C), `dup owner only`.
- [ ] **Step 2:** Прогнать — падает.
- [ ] **Step 3:** Миграция 453.
- [ ] **Step 4:** Тесты проходят.
- [ ] **Step 5:** Подпись журнала `dup_kept: "решил(а), что это разные гости"`.
- [ ] **Step 6: Commit** `git commit -m "Гости: пары на разбор дублей (453)"`

### Task 5: Экран «Разбор дублей»

**Files:**
- Create: `src/app/(dashboard)/crm/guests/duplicates/page.tsx`, `src/app/(dashboard)/crm/guests/duplicates/duplicates-client.tsx`
- Modify: `src/app/(dashboard)/crm/guests/actions.ts`, `src/app/(dashboard)/crm/guests/guests-client.tsx` (кнопка «Разбор дублей · N» в ряду инструментов — только владельцу и при N > 0), `src/lib/guests/types.ts`
- Modify: `docs/handbook/crm/guests.md` (раздел «Разбор дублей»), `guests-help.tsx`

**Interfaces:**
- Consumes: `crm_guest_dup_list`, `crm_guest_dup_decide` (Task 4).
- Produces (server actions, `actionResult`):
  - `loadGuestDuplicates(): Promise<ActionResult<GuestDuplicateList>>`
  - `decideGuestDuplicate(input: { id: string; action: "merge" | "keep"; keepId?: string; request: string }): Promise<ActionResult<{ status: "merged" | "kept" }>>`
  - TS: `GuestDuplicate = { id: string; source: "notion" | "phone_conflict"; a: Guest; b: Guest }`, `GuestDuplicateList = { open: number; rows: GuestDuplicate[] }`.

Экран: `PageFrame`, h1 «Разбор дублей» + счётчик «осталось N» в muted-строке; карточка пары — две колонки (фото, имя, телефон, группа QR, «С нами с», число визитов, анкета кратко) со ссылками на страницы гостей; под парой — «Оставить слева», «Оставить справа» (слияние, `useConfirm` с текстом «Карточка «{имя}» будет объединена с «{имя}» и уйдёт в архив. Отменить нельзя.») и «Разные люди». Решённая пара исчезает из списка сразу (данные после действия перечитываются серверным действием, не `revalidatePath`, — CLAUDE.md про запись адреса). Не-владелец → `EmptyState` «Разбор дублей доступен владельцу».

- [ ] **Step 1:** Server actions + типы; `pnpm exec tsc --noEmit`.
- [ ] **Step 2:** Страница и клиент.
- [ ] **Step 3:** Проверка на `127.0.0.1`: засеять две пары (`supabase/tests`-данные или руками), пройти «Оставить слева», «Разные люди», отказ при общей карте QR (текст ошибки по-русски на экране).
- [ ] **Step 4:** Справка.
- [ ] **Step 5:** `pnpm exec tsc --noEmit && pnpm lint`.
- [ ] **Step 6: Commit** `git commit -m "Гости: экран «Разбор дублей»"`

## PR 3 — перенос из Notion

### Task 6: Миграция 454 — сервисные RPC переноса

**Files:**
- Create: `supabase/migrations/454_crm_guest_import_notion.sql`
- Modify: `supabase/tests/guest-merge.sql`, `src/lib/audit/guests.tsx` (`notion_imported`)

**Interfaces:**
- Consumes: `crm_guest_origins`, `crm_guest_merge_data`, `crm_guest_dup_reviews`.
- Produces (только `service_role`; revoke + проверка `has_function_privilege` для `anon`/`authenticated`):
  - `public.crm_guest_import_snapshot(p_venue uuid) returns jsonb` → `[{id, name, phoneKey}]` живых гостей аккаунта, где `phoneKey = coalesce(phone_key, private.crm_guest_phone_of(id))` не null; `name` — `private.crm_guest_name(g, p_venue)`.
  - `public.crm_guest_import_notion(p_venue uuid, p_actor uuid, p_rows jsonb, p_friends jsonb, p_reviews jsonb) returns jsonb` → `{created, enriched, skipped, notes, friends, reviews}`. `p_actor` обязан быть владельцем аккаунта заведения. Строка `p_rows[i]`:
    `{notionIds: string[] (1..20), createdAt: iso, updatedAt: iso, guestId: uuid|null, patch: object, cars: string[], faceId: boolean|null, notes: [{body: string(1..1000), createdAt: iso}], legacyData: object}`.
    Поведение: если хоть один `notionIds` уже есть в `crm_guest_origins(source='notion')` — строка пропускается (`skipped`); `guestId` задан → `local_data = crm_guest_merge_data(local_data, patch)`, `cars`/`face_id` — объединение (иначе новый гость с `venue_id=p_venue`, `created_by=p_actor`); `patch` проверяется `crm_validate_guest_patch` и не содержит `groupTitle`/`discountPercent`/`logins`/`cars`/`faceId`; на каждый `notionId` — строка `crm_guest_origins` (`source_created_at=createdAt`, `source_updated_at=updatedAt`, у первого — `data=legacyData`); заметки — `crm_guest_notes` (`author_id=null`, `venue_id=p_venue`, `created_at` из строки); история `notion_imported`; затем `crm_guest_set_key(g.id, p_venue, false, true)`.
    `p_friends`: `[{a: notionId, b: notionId}]` → пары знакомых через origins (неизвестный id — пропуск). `p_reviews`: `[{notionId, otherNotionId?, guestId?}]` → `crm_guest_dup_reviews(source='notion')`, `on conflict do nothing`.
    Пакет — до 1000 строк; блокировки как у `crm_guest_import_legacy` (`crm-guest-phones:` аккаунта). Журнал: одна строка `crm.guest.notion_imported`, `entity_type='venue'`, `details` — числа.

- [ ] **Step 1: SQL-тесты** `import new` (строка без guestId → гость, origin с датой, заметка автора null), `import enrich` (guestId → пустой `work` заполнен, непустое имя не тронуто), `import twice` (тот же пакет второй раз → `created=0, skipped=n`, гостей не прибавилось), `import friends`, `import reviews`, `import denied` (`has_function_privilege('authenticated', 'public.crm_guest_import_notion(uuid,uuid,jsonb,jsonb,jsonb)', 'execute')` = false).
- [ ] **Step 2:** Прогнать — падает.
- [ ] **Step 3:** Миграция 454.
- [ ] **Step 4:** Тесты проходят.
- [ ] **Step 5:** Подпись `notion_imported: "перенёс(ла) гостей из Notion"` + числа в деталях.
- [ ] **Step 6: Commit** `git commit -m "Гости: сервисный перенос из Notion (454)"`

### Task 7: План переноса — чистый TS

**Files:**
- Create: `src/lib/guests/notion-import.ts`
- Test: `src/lib/guests/notion-import.test.mts`

**Interfaces:**
- Consumes: `namesMatch`, `mergeGuestData`, `phoneKey` (Task 2).
- Produces:
  - `type NotionGuestCard = { id: string; createdTime: string; lastEditedTime: string; props: Record<string, unknown>; photos: string[] /* локальные пути */ }` — формат выгрузки Task 8.
  - `cardToRow(card: NotionGuestCard): { name: string; phoneKey: string | null; patch: Record<string, unknown>; cars: string[]; faceId: boolean | null; notes: { body: string; createdAt: string }[]; legacyData: Record<string, unknown> }`
  - `planNotionImport(cards: NotionGuestCard[], crm: { id: string; name: string; phoneKey: string }[]): NotionImportPlan`
  - `type NotionImportPlan = { rows: ImportRow[] /* формат p_rows Task 6, плюс photos: string[] */; friends: { a: string; b: string }[]; reviews: { notionId: string; otherNotionId?: string; guestId?: string }[]; stats: { cards: number; rows: number; created: number; enriched: number; mergedCards: number; reviewPairs: number; notes: number; photos: number; noPhone: number } }`

Соответствие полей Notion → `patch` (ключи `guestDataSchema`): «Имя / Фамилия» → `name`;
«Телефон» → `contacts` (как есть); «День рождения» → `day/month/year`; «Instagram» → `instagram`;
«Место работы» → `work`; «Общительность» → `sociability`; «Тип личности» → `personality`;
«Хобби» → `hobbies`; «Алкоголь» → `alcohol`; «Перемещения» → `mobility`; «Лояльность» →
`benefits`; «Постоянный гость» → `regular`; «Каналы связи» → `channels`; «Face ID» → `faceId`;
«Авто» → `cars` (разбить по запятым на номера, убрать пробелы, заглавными, 1–20 знаков);
«Исключение» (галочка гостей с исключениями из правил) — своего поля нет: если стоит, а
«Лояльность» пуста → заметка `В Notion отмечен как гость с исключениями из правил`.
«Комментарий», «Комментарий / КМ», «Обратная связь», «Comment» →
`notes` с телом `«<поле>» из Notion: <текст>` (длиннее 1000 — частями), `createdAt` =
`createdTime` карточки. Всё остальное (кальян, зоны, игры, группа, «Клиент QR», «Промокод»,
визитные поля, названия связанных страниц) → `legacyData.fields`.

Алгоритм `planNotionImport`:
1. Карточки без `phoneKey` — каждая отдельной строкой без `guestId` (`noPhone`).
2. Группы по `phoneKey`; внутри — кластеры: карточка входит в кластер, только если `namesMatch` с **каждой** его карточкой (иначе новый кластер); порядок — по `createdTime`.
3. Кластер → одна строка: `notionIds` всех карточек, `createdAt` = самый ранний, `updatedAt` = самый поздний, `patch` = `mergeGuestData` по порядку создания (ранняя — основа), заметки — все.
4. Два и больше кластеров на одном номере → пары `reviews` между первыми карточками кластеров.
5. Кластер против `crm` с тем же `phoneKey`: ровно один гость с `namesMatch` (по самому длинному имени кластера) и он ещё не занят другим кластером → `guestId`; иначе `guestId=null` и пара `reviews` с каждым гостем CRM на этом номере.
6. «Компания» (связь карточек) → `friends` по id первых карточек кластеров (без пар внутри кластера).

- [ ] **Step 1: Тесты** (`node:test`, данные — маленькие фабрики карточек):
  - `cardToRow fields`: все поля из таблицы выше попадают в свои ключи; «Хобби» `["Кино"]` → `hobbies:["Кино"]`; ДР `2023-12-03` → `{day:3, month:12, year:2023}`; длинный комментарий 2 500 знаков → 3 заметки.
  - `planNotionImport merge`: «Иван» и «Иван Петров» на одном номере → 1 строка, 2 `notionIds`, имя «Иван Петров».
  - `planNotionImport transitive`: «Иван», «Иван Петров», «Иван Сидоров» → 2 строки, 1 пара в `reviews`.
  - `planNotionImport crm match`: CRM «Петров Иван» на номере → `guestId` задан, `enriched=1`.
  - `planNotionImport crm conflict`: CRM «Мария» на номере, Notion «Иван» → `guestId=null`, пара `{notionId, guestId}`.
  - `planNotionImport no phone`: карточка «Олег» без телефона и «Олег» с телефоном → 2 строки.
  - `stats`: сумма `created + enriched = rows`, `mergedCards = cards - rows`.
- [ ] **Step 2:** `node --test --experimental-strip-types src/lib/guests/notion-import.test.mts` → FAIL.
- [ ] **Step 3:** Реализация.
- [ ] **Step 4:** Тот же запуск → PASS.
- [ ] **Step 5: Commit** `git commit -m "Гости: план переноса из Notion"`

### Task 8: Скрипты выгрузки и применения

**Files:**
- Create: `scripts/export-guests-notion.mjs`, `scripts/import-guests-notion.mjs`
- Modify: `.env.local.example` (`NOTION_TOKEN=` с комментарием «интеграция с доступом к базе CRM, только для разового переноса»), `.gitignore` (папка `tmp/notion-guests/`)

**Interfaces:**
- Consumes: `planNotionImport`, `cardToRow` (Task 7); RPC Task 6.
- Produces (CLI):
  - `node scripts/export-guests-notion.mjs --data-source ef90fb62-5d25-424d-8969-041f3030fc6f --out tmp/notion-guests` → `cards.json` (`NotionGuestCard[]`, 0600) + `photos/<pageId>-<n>.<ext>` (сразу после чтения страницы: ссылки Notion на файлы живут час). Связи («Миксы», «Любит», «Не любит», «Любимые зоны», «Группа клиента», «Настольные игры», «Игры PlayStation», «Зона») — названиями связанных страниц (кэш по id). Печатает только `{cards, photos, failedPhotos}`.
  - `node --experimental-strip-types scripts/import-guests-notion.mjs --cards tmp/notion-guests/cards.json --venue <uuid> --actor <owner uuid> --manifest tmp/notion-guests/manifest.json` → берёт `crm_guest_import_snapshot`, строит план, пишет манифест (0600), печатает `stats` и `sha256` манифеста.
  - `… --apply --confirm <sha256>`: загружает фото в `crm-guest-photos/<account>/guests/<uuid>.<ext>` (≤ 5 МБ, jpg/png/webp; имя файла запоминается в манифесте — повтор не грузит заново), подставляет `photoPath`, вызывает `crm_guest_import_notion` пакетами по 500 строк, затем один вызов с `p_rows=[]` и `friends`/`reviews`; печатает суммарный ответ. Без `--confirm` равного текущему `sha256` — отказ. Нелокальный адрес Supabase — только с `--allow-remote` (образец `import-candidates-notion.mjs`).

- [ ] **Step 1:** Экспорт: прогнать на реальной базе (нужен `NOTION_TOKEN` и доступ интеграции к базе «CRM» — попросить Павла открыть доступ) → `cards: 4652`.
- [ ] **Step 2:** План на локальной базе (`pnpm db:reset` + засеянные гости) → проверить, что `stats.cards = 4652`, `created + enriched = rows`.
- [ ] **Step 3:** `--apply` локально, затем повторный `--apply` → второй раз `created: 0`.
- [ ] **Step 4:** Открыть `/crm/guests` и «Разбор дублей» на `127.0.0.1`: перенесённый гость с фото, заметками «из Notion», «С нами с» = дата Notion.
- [ ] **Step 5: Commit** `git commit -m "Гости: скрипты выгрузки и переноса из Notion"`

### Task 8b: «Из Notion» во вкладке «Предпочтения»

**Files:**
- Modify: `supabase/migrations/454_crm_guest_import_notion.sql` (та же миграция, PR 3): `crm_guest_detail` пересоздаётся из версии 452 и с правом на подробности добавляет `'notionPrefs'` — объект из `origins.data->'fields'` источника `notion` с ключами «Крепость», «Миксы», «Любит», «Не любит», «Фрукты», «Премиум», «Любимые зоны», «Время посещения», «Настольные игры», «Игры PlayStation» (непустые; у слитых — объединение списков).
- Modify: `src/lib/guests/types.ts` (`GuestDetail.notionPrefs?: Record<string, string[]>`), `src/app/(dashboard)/crm/guests/[id]/_components/guest-preferences-tab.tsx`, `docs/handbook/crm/guests.md`

- [ ] **Step 1:** SQL-тест `notion prefs` в `guest-merge.sql`: после переноса строки с `legacyData.fields.Крепость=["Средний"]` → `crm_guest_detail(...)->'notionPrefs'->'Крепость' = '["Средний"]'`; без права на подробности ключа нет.
- [ ] **Step 2:** Прогнать — падает; дописать в 454; прогнать — проходит.
- [ ] **Step 3:** Во вкладке — `ProfileSection` «Из Notion» (только чтение, строки `Row` + `Chips`, порядок ключей как выше), над плашками «появится»; блока нет, если `notionPrefs` пуст. Справка: одна строка о блоке.
- [ ] **Step 4:** `pnpm exec tsc --noEmit && pnpm lint`; проверить на `127.0.0.1` у перенесённого гостя.
- [ ] **Step 5: Commit** `git commit -m "Гости: кальянные предпочтения из Notion во вкладке «Предпочтения»"`

### Task 9: Прод (не код, вместе с Павлом)

- [ ] Миграции 451–454 на прод по runbook (memory `self_hosted_supabase`, `prod_migration_drift_122`): от `supabase_admin`, строка в `schema_migrations` после каждой.
- [ ] Деплой приложения (Coolify, вручную).
- [ ] План переноса против прод-снимка (`--allow-remote`, без `--apply`) → **числа Павлу**: сколько карточек, создадим, дополним, склеим внутри Notion, пар в разбор, без телефона, фото.
- [ ] После «да» Павла — `--apply --confirm <sha256> --allow-remote`; сверить ответ с планом.
- [ ] Удалить `tmp/notion-guests/` с диска после проверки.
- [ ] Notion не выключаем на этом шаге (этап 4 дизайна).
