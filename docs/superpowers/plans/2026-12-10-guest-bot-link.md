# Гости, этап 3: предпочтения из бота (CRM-часть) — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** CRM сама забирает гостей у Telegram-бота, связывает их с гостями базы и показывает
вкусы, миксы и избранное в блоке «Из бота» вкладки «Предпочтения»; отметки «Из Notion» про
кальян убираются у всех.

**Architecture:** бот отдаёт `GET /api/crm/guests/changes` (делается отдельной сессией в
репозитории chilling-app по контракту спеки). CRM: подключение «Бот» в настройках интеграций
(таблица `public.crm_bot_connections`, ключ шифруется `encryptSecret`); шаг общего cron раз в
5 минут читает порции и отдаёт каждую в одну SQL-команду `crm_bot_apply`, которая
сопоставляет гостей, пишет снимок в `private.crm_guest_origins` (source `bot`) и курсор одной
транзакцией; карточка читает снимок через `crm_guest_bot_profile`.

**Tech Stack:** Postgres (SECURITY DEFINER, `set search_path=''`), Next.js 15 server actions,
React 19 по `docs/design-system.md`, `zod`, `node:test`, SQL-тесты.

**Spec:** `docs/superpowers/specs/2026-12-10-guest-bot-link-design.md` (раздел «Контракт» —
обязательный формат ответа бота).

## Global Constraints

- Миграция `522_crm_guest_bot_link.sql` (последняя в `origin/main` — 521; перепроверить
  `origin/main` и открытые PR перед PR и перед мержем, memory `migration_numbering_rebase`).
  Свои `begin`/`commit`, `set local lock_timeout='5s'`; `set search_path=''` у каждой функции;
  revoke/grant + проверка `has_function_privilege` → `raise exception`; тексты ошибок по-русски.
- Серверные функции (`crm_bot_apply`, `crm_bot_targets`) — `revoke execute … from public, anon,
  authenticated`, `grant … to service_role`; пользовательская `crm_guest_bot_profile` — `grant
  … to authenticated`, доступ через `private.crm_guest_scope(p_venue)` +
  `has_permission('crm.view_guest_details')` (иначе `null`, не ошибка).
- `public.crm_bot_connections`: RLS включён, политик нет, `revoke all … from anon,
  authenticated`; читает и пишет только сервер (admin-клиент). Адрес и ключ — только в этой
  таблице, не в коде и не в `NEXT_PUBLIC_*` (репозиторий публичный).
- Запрос к боту: `Authorization: Bearer <ключ>`, таймаут 15 с, только `https://` (локально
  допускается `http://127.0.0.1` / `http://localhost`); в лог — только вид сбоя (код ответа,
  `timeout`, `network`, `parse`), без тела ответа и без ключа.
- Сопоставление (спека, «Сопоставление гостей в CRM»): ключ бота уже связан (`crm_guest_origins`
  source `bot`, `external_id = botId`; если гость объединён — идти по `merged_into` до живого) →
  `qrId` карты заведения бота (`cards[].venueId = bot_venue_id`) в `private.crm_guest_links`
  заведения подключения → `phoneVerified` и ровно один живой гость аккаунта с `phone_key =
  phone` → новый гость. Неподтверждённый телефон не склеивает.
- Новый гость: `local_data` — `name` (имя + фамилия через пробел), `contacts` (`+7` + 10 цифр),
  `day`/`month`/`year` из `birthDate`, `gender` по `sex`, если в CRM так называются поля (смотри
  `crm_guest_data`/импорт Notion 461); `phone_key` — только при `phoneVerified` и если номер не
  занят другим живым гостем. Связанному гостю анкету не перезаписывать (дополнять только пустое
  имя и ДР). История — `crm_guest_history` с `actor_name = 'Бот'`: `source_created`,
  `source_linked`; обновление снимка истории не пишет (снимок меняется часто).
- `removed` — удалить строку `crm_guest_origins` (source `bot`), гостя не трогать.
- Блокировки — как у Quick Resto (467): `pg_advisory_xact_lock(hashtextextended('crm-guest-phones:'||account,0))`
  на порцию.
- Журнал (`writeAuditEvent`): сохранение подключения — `integration.updated` (как у прочих
  интеграций) с `details.provider = 'bot'`; синхронизация журнал не пишет (фоновая, как
  чтение гостей Quick Resto).
- «Из Notion»: в UI показывать только «Любимые зоны» и «Время посещения» (с прежним скрытием
  при портрете); данные Notion в базе не удалять.
- UI — `docs/design-system.md`; без многоточий в именах; без « · »; «в боте» — бейдж по
  рецепту палитры (memory `feedback_dark_mode_badge_palette`).
- Справка: `docs/handbook/crm/guests.md`, `guests-help.tsx`, справка интеграций
  (`integrations-help.tsx`); «Что нового» на станции — строка в `minor` (CLAUDE.md, раздел
  «Что нового»).
- Локальная база общая: без `pnpm db:reset`; SQL-тесты в `begin … rollback`.

## Review Focus

1. Бот ответил 500 / таймаутом / мусором посреди первого прохода — курсор не сдвинулся, уже
   записанные порции целы, следующий тик продолжит с того же места.
2. Одна порция содержит двух гостей бота с одним подтверждённым телефоном — склеивается только
   первый, второй — новый гость без `phone_key` (не два в одного).
3. Гостя бота объединили в CRM с другим — следующая порция обновляет снимок у оставшегося, а
   не заводит нового.
4. Хостес без `crm.view_guest_details` открывает гостя — блока «Из бота» нет, и сервер его не
   отдаёт.
5. Подключение выключено или ключ неверный (401) — шаг cron не падает и не задерживает тик,
   в настройках видно «бот не пустил: проверьте ключ».

---

### Task 1: База (миграция 522)

**Files:** Create `supabase/migrations/522_crm_guest_bot_link.sql`,
`supabase/tests/guest-bot-link.sql`.

**Produces:**
- `public.crm_bot_connections(account_id uuid pk references accounts, venue_id uuid not null`
  (заведение CRM; композитный FK `(account_id, venue_id)` на `venues` по CONVENTIONS),
  `bot_venue_id integer not null default 1 check (>0), base_url text not null, key_encrypted,
  key_iv, key_tag text not null, enabled boolean not null default true, cursor text, next_sync_at
  timestamptz not null default now(), sync_started_at timestamptz, last_ok_at timestamptz,
  last_error text, last_error_at timestamptz, last_result jsonb, created_by uuid, updated_at
  timestamptz)`.
- `public.crm_bot_apply(p_account uuid, p_guests jsonb, p_removed jsonb, p_after text, p_cursor
  text) returns jsonb` — `{created, linked, updated, removed, skipped}`. В начале сверяет
  `crm_bot_connections.cursor is not distinct from p_after` (иначе `raise exception 'Курсор
  бота изменился — порция пропущена'`), в конце пишет `cursor = p_cursor`. Невалидный снимок
  (нет `botId`, `phone` не 10 цифр при наличии) — `skipped`, не ошибка.
- `public.crm_guest_bot_profile(p_venue uuid, p_guest uuid) returns jsonb` — `null` без права
  или без снимка; иначе `{changedAt, telegram: bool, taste, mixes, favorites}` из `data`
  (без телефона и ДР — они уже в анкете).
- [ ] RED-тест: создание нового гостя; связь по `qrId`; связь по подтверждённому телефону;
  неподтверждённый телефон — новый гость без `phone_key`; два гостя бота с одним телефоном в
  порции; повтор той же порции — без дублей (идемпотентно); `removed` удаляет снимок; гость
  объединён → обновляется оставшийся; неверный `p_after` — отказ без записи; профиль без права —
  `null`; `anon`/`authenticated` — нет EXECUTE на `crm_bot_apply`.
- [ ] Миграция, накат локально (`psql` в контейнере `supabase_db_crm`), PASS + прежние
  `guest-merge*.sql`, `guest-statuses.sql`.
- [ ] Commit `Гости: связь с ботом — база (522)`.

### Task 2: Синхронизация

**Files:** Create `src/lib/guests/bot-sync.ts`, `src/lib/guests/bot-sync.test.mts`; Modify
`src/app/api/cron/sales-shifts/route.ts`, `docs/sales-shifts.md`.

**Interfaces:**
- Consumes: `crm_bot_apply`, `crm_bot_connections` (Task 1); `decryptSecret` из
  `src/lib/integrations/crypto.ts`.
- Produces: `parseBotChanges(json: unknown): { cursor: string; hasMore: boolean; guests: unknown[];
  removed: string[] }` (бросает `BotSyncError('parse')` при неверной форме верхнего уровня; сами
  снимки проверяет база); `syncBotConnection(conn, opts: { fetch?: typeof fetch; deadline: number
  }): Promise<BotSyncResult>`; `processDueBotSync(now = Date.now()): Promise<BotSyncResult | null>`;
  `type BotSyncResult = { pages: number; created: number; linked: number; updated: number; removed:
  number; skipped: number; failure: null | "http-401" | "http-<код>" | "timeout" | "network" |
  "parse" | "cursor" }`.
- [ ] Тесты (`fetch` подменяется): порции идут, пока `hasMore`, и не дольше срока (20 с); 401 →
  `failure: "http-401"`, курсор не трогается; мусор в ответе → `parse`; `after` берётся из
  курсора подключения и передаётся `encodeURIComponent`; заголовок `Authorization` есть, ключа нет
  в сообщениях ошибок.
- [ ] `processDueBotSync`: захват — условный `update` по `sync_started_at` (пусто или старше
  2 минут) и `enabled and next_sync_at <= now()`; после — `next_sync_at = now + 5 мин`,
  `last_ok_at`/`last_error`/`last_result`, `sync_started_at = null`. Подключения по одному за
  тик (сначала самое просроченное).
- [ ] В `route.ts` — шаг после `refreshDueGuestMetrics` в своём `try/catch`; не запускается в
  тике синка номенклатуры и ручного чтения гостей (как остальные шаги); в ответе тика
  `botSync` (`pages`, `failure`). `docs/sales-shifts.md` — абзац про шаг.
- [ ] `tsc`, `lint`, `node --test --experimental-strip-types --experimental-vm-modules
  src/lib/guests/*.test.mts`; Commit `Гости: синхронизация с ботом`.

### Task 3: Подключение «Бот» в настройках

**Files:** Create `src/app/(dashboard)/settings/integrations/bot/{page.tsx,loading.tsx,
bot-settings.tsx,actions.ts}`; Modify `settings/integrations/page.tsx` (карточка «Telegram-бот
гостей»), `_components/integration-logo.tsx` (провайдер `bot`, если логотипы по провайдеру),
`_components/integrations-help.tsx`.

**Interfaces:**
- Consumes: `integrationScope(true)` (только владелец), `encryptSecret`, `integrationVenues()`,
  `syncBotConnection` (Task 2).
- Produces: `readBotConnection()`, `saveBotConnection(input)`, `syncBotNow()` — через
  `actionResult(…, "<русский fallback>")`.
- [ ] Форма: адрес бота (https), ключ (поле только для ввода; сохранённый показывается как
  «Ключ сохранён», пустое поле при сохранении ключ не меняет), заведение CRM (выбор),
  номер заведения в боте (по умолчанию 1), «Включено». Состояние: последний успешный опрос,
  последняя ошибка словами (`http-401` → «Бот не пустил: проверьте ключ», `timeout` / `network`
  → «Бот не отвечает», `parse` → «Бот ответил непонятно», `cursor` → «Опрос пересёкся с другим —
  повторится сам»), итоги последнего опроса (новых, связано, обновлено). «Обновить сейчас» —
  один проход `syncBotConnection` с тем же захватом, что cron (занято — «Опрос уже идёт»).
- [ ] Сохранение → `writeAuditEvent` `integration.updated` с `details: { provider: "bot" }`
  (без адреса и ключа); после записи `.select("id")` и отказ при пустом результате.
- [ ] `tsc`, `lint`; проверка в браузере (1440 и 375 px) против локального бота или заглушки;
  Commit `Гости: подключение бота`.

### Task 4: «Из бота» в карточке, «Из Notion» про кальян

**Files:** Create `src/lib/guests/bot-profile.ts` (+ `.test.mts`),
`src/app/(dashboard)/crm/guests/[id]/_components/guest-bot-block.tsx`; Modify
`crm/guests/actions.ts` (чтение профиля), `crm/guests/[id]/page.tsx` или `guest-page.tsx`
(загрузка вместе с гостем), `guest-preferences-tab.tsx`, шапка/«Сводка» гостя (`guest-page.tsx`,
`guest-aside.tsx`), `src/lib/guests/types.ts` (ключи «Из Notion» для показа),
`guests-help.tsx`, `docs/handbook/crm/guests.md`, `src/content/station-news/`.

**Interfaces:**
- Consumes: `crm_guest_bot_profile` (Task 1); `origins` гостя (уже в `crm_guest_detail`).
- Produces: `parseGuestBotProfile(json: unknown): GuestBotProfile | null` — кривые поля
  отбрасываются, блок не падает; `type GuestBotProfile = { changedAt: string | null; telegram:
  boolean; taste: { strength: number | null; likedDirections: string[]; dislikedDirections:
  string[]; sour: "like" | "dislike" | null; cool: "like" | "dislike" | null; wishlist: string[];
  dismissed: string[] } | null; mixes: { name: string; servedAt: string; rating: number | null;
  review: string | null; dislikes: string[] }[]; favorites: { name: string; addedAt: string }[] }`.
- [ ] Блок «Из бота» во вкладке «Предпочтения» (выше «Из Notion»): «Крепость N из 10»,
  «Любит» / «Не любит» (направления + «кислинка», «холодок» словами), «Хочет попробовать»,
  «Не моё», «Миксы» (название, дата рабочим днём не нужна — календарная `дд.мм.гггг`, звёзды,
  отзыв, «не понравилось»), «Избранное». Пустые строки не показываются; нет профиля — нет блока.
  Подпись «обновлено дд.мм».
- [ ] «Из Notion»: показывать только «Любимые зоны» и «Время посещения»; удаление отметок
  работает как раньше для оставшихся.
- [ ] Бейдж «в боте» в muted-строке под именем (memory `feedback_detail_page_with_tabs`), если
  среди `origins` есть `bot`.
- [ ] Справка: что такое «Из бота», откуда данные, как часто обновляются, почему гость мог
  появиться дважды (неподтверждённый телефон → «Совпадения телефона»); «Что нового» — `minor`
  строка (дата — предполагаемый день выкатки).
- [ ] Тесты разбора, `tsc`, `lint`, все `node --test` в `src/lib/guests` и
  `src/content/station-news`; проверка в браузере (гость со снимком бота из SQL-теста, 1440 и
  375 px, без права на подробности); Commit `Гости: предпочтения из бота в карточке`.
