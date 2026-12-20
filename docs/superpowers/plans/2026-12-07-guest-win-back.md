# Гости, этап 2, часть 4: «Кого вернуть» — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** экран «Кого вернуть» со списками гостей, с которыми стоит связаться (остывают, не
вернулись после первого визита, ходят реже, пропали), с телефоном и тем, что гость любит, и
действиями «Связались» и «Не беспокоить».

**Architecture:** списки читаются из хранимых метрик и выжимки (481, 489) одной RPC с вкладкой
и страницей; контакты — новая таблица `private.crm_guest_contacts`, «Не беспокоить» —
`private.crm_guest_dnd`; команда `crm_guest_contact_command` с ключом запроса пишет контакт,
заметку гостя (444) и одну строку журнала. Экран — `/crm/guests/return` (на станции доступен
префиксом `/crm/guests`).

**Tech Stack:** Postgres (SECURITY DEFINER, `set search_path=''`), Next.js server actions,
React 19 по `docs/design-system.md`, `node:test`, SQL-тесты.

**Spec:** `docs/superpowers/specs/2026-12-01-guest-portrait-from-checks-design.md`, раздел
«Кого вернуть» (решение владельца: и управляющим, и хостес на станции, правом
`crm.view_guest_details`).

## Global Constraints

- Миграция `500_crm_guest_win_back.sql` (номер проверен по `origin/main` 397d3db4 — последняя
  499; открытый PR #877 занимает 503; перепроверить в `origin/main` и открытых PR перед мержем;
  в заголовке PR указывать 500). `set search_path=''`; revoke/grant +
  `has_function_privilege`; тексты по-русски; журнал — одна строка на команду, коды
  `crm.guest.contacted`, `crm.guest.dnd_set`, `crm.guest.dnd_cleared` с фразами в
  `src/lib/audit/guests.tsx`.
- Доступ: список и действия — `crm.view_guest_details` (входит в набор станции). Заведение —
  активное; гость — живой (`merged_into is null`, не в архиве).
- Вкладки и порядок:
  1. «Остывают» (`cooling`) — по убыванию визитов за 12 месяцев, затем среднего чека за год;
  2. «Не вернулись» (`not_returned`) — последний визит, сначала самые недавние;
  3. «Ходят реже» (`slowing`) — по убыванию визитов за 12 месяцев;
  4. «Пропали» (`lost`) — последний визит не старше 180 дней, сначала самые недавние.
  Гость с «Не беспокоить» не попадает ни в одну вкладку. Гость, с которым связались, скрыт
  `contactSnoozeDays` дней (по умолчанию 14, порог в правилах статусов, 1–90) **или** до своего
  следующего визита после контакта — что раньше. Срок — по рабочим датам: контакт в рабочий
  день D скрывает гостя по D + `contactSnoozeDays` включительно (дни считаются со следующего
  рабочего дня после контакта).
- Строка: имя (ссылка на гостя), телефон (первый номер, как в списке гостей), статус и с какого
  дня (`statusSince`, если показывается), «обычно раз в N дней», последний визит, «любит …» и
  2–3 позиции из выжимки, средний чек за год. Если с гостем связывались раньше (контакт старше
  срока скрытия) — «Связывались 12.11: звонок, обещал прийти».
- «Связались»: канал (`call` «Звонок», `telegram` «Telegram», `whatsapp` «WhatsApp», `other`
  «Другое») и итог одной строкой (до 300 знаков, необязательно). Пишет контакт, заметку гостя
  «Связались (звонок): итог» (как обычная заметка, автор — кто нажал) и журнал.
- «Не беспокоить»: из строки («⋯») и в карточке гостя; снимается только в карточке.
- Новая пишущая форма — по правилам выкатки CLAUDE.md: `deploySafe`, `useDeployDraft`, ключ
  запроса на открытую форму; повтор с тем же ключом — прежний ответ.
- Счётчик «Остывают: N» — кнопка в инструментах списка гостей (как «Совпадения телефона»),
  только при N > 0 и праве `crm.view_guest_details`.
- Локальная база общая: без `pnpm db:reset`; SQL-тесты `begin … rollback`.
- UI — `docs/design-system.md` (таблица списка, `TableControlPin`, `ConfirmDialog`,
  статусные бейджи); справка — `docs/handbook/crm/guests.md`, `guests-help.tsx`.

## Решения контролёра

- R1. Отдельного права не заводим (решение владельца): доступ — `crm.view_guest_details`.
- R2. Контакт — отдельная таблица, а не только заметка: по ней считается скрытие и «связывались».
- R3. Пороги скрытия — ключ `contactSnoozeDays` в правилах статусов (481), без нового раздела
  настроек: поле добавляется в раздел «Статусы гостей».

## Review Focus

1. Гость пришёл на следующий день после «Связались» — снова виден, если по-прежнему в статусе.
2. Двойное нажатие «Связались» (сеть, повтор) — один контакт, одна заметка, одна строка журнала.
3. Хостес без права на подробности не открывает экран (и сервер отказывает).
4. Объединённый или архивный гость не попадает в списки.
5. Список на ~500 гостей во вкладке открывается быстро (страницы по 50).

---

### Task 1: База (миграция 500)

**Files:** Create `supabase/migrations/500_crm_guest_win_back.sql`,
`supabase/tests/guest-win-back.sql`; Modify `src/lib/audit/guests.tsx` (фразы).

**Produces:**
- `private.crm_guest_contacts(account_id, id uuid, venue_id, guest_id, channel text, outcome
  text null, author_id uuid, created_at timestamptz, request_id uuid unique)`;
  `private.crm_guest_dnd(account_id, guest_id, set_by, set_at, primary key(account_id,guest_id))`.
- `public.crm_guest_win_back(p_venue uuid, p_tab text, p_page int default 0, p_size int default
  50) returns jsonb` — `{tab, total, counts:{cooling, not_returned, slowing, lost}, rows:[{id,
  name, photoPath, phone, status, statusSince, intervalDays, lastVisit, visits12m, avgCheck12m,
  brief, lastContact:{at, channel, outcome}|null}]}`.
- `public.crm_guest_contact_command(p_venue uuid, p_action text, p_guest uuid, p_channel text
  default null, p_outcome text default null, p_request uuid default null) returns jsonb` —
  `contacted` | `dnd_set` | `dnd_clear`; повтор по `p_request` — прежний ответ.
- `crm_guest_detail` (тело — последняя версия в main) — ключ `dnd` (bool); правила статусов —
  ключ `contactSnoozeDays` (пересоздать `crm_guest_status_limits`/чтение из 481 по последней
  версии).
- `public.crm_guest_win_back_count(p_venue uuid) returns integer` — «Остывают» для счётчика.
- [ ] RED-тест: вкладки и порядок; скрытие по сроку и до следующего визита; «Не беспокоить»;
  объединённый/архивный гость не виден; повтор `p_request`; заметка создаётся; права
  (`authenticated` без `crm.view_guest_details` — отказ «Нет доступа к гостям» через проверку
  в функции; `anon` — нет EXECUTE).
- [ ] Миграция, накат локально, PASS (+ `guest-statuses.sql`, `guest-portrait.sql`).
- [ ] Commit `"Гости: «Кого вернуть» — база (500)"` (фактический коммит назывался «(497)», номер потом сменён на 500).

### Task 2: Экран, действия, счётчик, карточка

**Files:** Create `src/app/(dashboard)/crm/guests/return/{page.tsx,return-client.tsx,
loading.tsx,error.tsx}`, `src/lib/guests/win-back.ts` (+ тест разбора); Modify
`crm/guests/actions.ts`, `guests-client.tsx` (счётчик), страница гостя (бейдж и действие «Не
беспокоить»), раздел «Статусы гостей» в настройках (`contactSnoozeDays`).
- [ ] Вкладки с числами, таблица по дизайн-системе, страницы по 50, на телефоне — карточки.
- [ ] «Связались» — окно (канал, итог), `deploySafe` + `useDeployDraft` + ключ запроса; после
  — перечитать список серверным действием.
- [ ] «⋯» → «Не беспокоить» с `ConfirmDialog`; в карточке гостя — бейдж «Не беспокоить» и
  снятие.
- [ ] Тесты разбора, `tsc`, `lint`; проверка в браузере (в т.ч. ширина 375 px).
- [ ] Commit `"Гости: экран «Кого вернуть»"`.

### Task 3: Меню и справка

**Files:** `src/components/shared/nav-sections.ts` (пункт «Кого вернуть» в CRM под «Гости»,
право `crm.view_guest_details`), `docs/handbook/crm/guests.md`, `guests-help.tsx`.
- [ ] Пункт меню (на станции — тоже, путь под `/crm/guests`).
- [ ] Справка: зачем экран, вкладки, «Связались», срок скрытия, «Не беспокоить».
- [ ] `tsc`, `lint`; Commit `"Гости: «Кого вернуть» — меню и справка"`.
