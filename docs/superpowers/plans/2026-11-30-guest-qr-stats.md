# Гости: дата регистрации и чеки из Quick Resto, гости без чеков — план (часть 1)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development.

**Goal:** «С нами с» учитывает дату регистрации клиента в Quick Resto; по каждому клиенту QR
известно число чеков, первый и последний чек, оборот; гости только из QR без единого чека не
заводятся и (по отдельной команде) удаляются.

## Решения владельца (30.11.2026)

- «С нами с» — по дате регистрации в Quick Resto (и прочим датам: Notion, карточка у нас —
  самая ранняя).
- Клиентов QR без чеков не переносить; уже перенесённых — удалить.
- Бота (chilling-app) не трогать. Карты пользователей бота при объединении не меняют; если что-то
  сломается — правят руками.
- (Часть 2, отдельный план) При объединении, когда у обоих гостей есть карта QR: перенос бонусов
  на оставшуюся карту, мягкое удаление лишней карты в QR, объединение у нас.

## Факты живой проверки Quick Resto (только чтение, 30.11.2026)

- Отчёт гостей `report.datasources.bonuses/select` vid 29: 2 533 клиента; полей даты
  регистрации, оборота, чеков **нет**.
- Карточка клиента: back-office `GET /platform/data/crm.customer/read?id=&className=ru.edgex.quickresto.modules.crm.customer.CrmCustomer`
  → `createTime` (мс); public `GET /platform/online/api/read?moduleName=crm.customer&className=…CrmCustomer&objectId=`
  (Basic, `Content-Type: application/json`) → `createTime` строкой ISO. По одному запросу на клиента.
- Накопления: `GET /platform/data/crm.customer.accrual/select?start=&count=&businessDayOffsetInMs=&timeZone=0`
  без фильтра по клиенту отдаёт строки всех клиентов, по убыванию `regTime`; строка =
  транзакция по чеку: `tranOwner{id}` (= id клиента), `orderWeb{id}` (= id чека), `regTime`
  (мс), `amount`, `totalSum`, `type` (CREDIT), `result` (APPROVED / CANCELLED). Страница до
  5 000 строк (~43 с); 2 000 — ~17 с. Токен back-office живёт минуты — перелогин между
  страницами. Больше 20 000 строк всего (за 2025–2026 — 928 клиентов с чеками).
- В `front.orders.orderinfoweb` ссылки на клиента нет — чеки клиента считать по накоплениям.

## Global Constraints

- Миграция `467_crm_guest_qr_stats.sql` (main заканчивается на 466; открытые #846 — 463,
  #732 — 457; перепроверить перед PR). `set search_path=''`, revoke/grant +
  `has_function_privilege`, сервисные функции — только `service_role`. Тексты по-русски.
  `create or replace` — тело из последней версии (`crm_guest_since` — 459;
  `crm_guest_publish_next` — 431).
- Квота и пауза Quick Resto (429) — общая пауза подключения, как у соседних полос
  (`src/lib/sales/rate-limit.ts`). Новая полоса обработчика — в трёх местах (memory
  `feedback_worker_lane_constraint`): модуль ротации, `route.ts`, check-ограничение lane.
- Только чтение Quick Resto в этой части. Персональные данные в журналы не писать.
- Удаление гостей без чеков на проде — **отдельной командой после показа числа владельцу**,
  не автоматически.
- Локальная база общая: без `pnpm db:reset`.

### Task 1: Миграция 467

- Таблица `private.crm_guest_qr_stats(account_id, venue_id, qr_id bigint, created_at_qr
  timestamptz, checks integer not null default 0, first_check_at timestamptz, last_check_at
  timestamptz, turnover numeric, stats_at timestamptz, created_read_at timestamptz,
  primary key(venue_id, qr_id))`, композитный FK на заведение, RLS, revoke от всех ролей.
- Состояние чтения накоплений по заведению (курсор `regTime` последней учтённой строки, фаза
  backfill/incremental, время последнего прогона) — в той же миграции.
- Сервисные RPC (только `service_role`): записать даты регистрации пачкой; записать
  накопленные агрегаты пачкой (инкремент: число **разных** чеков APPROVED, первый/последний
  чек, оборот; отменённые не считаются; повтор той же строки не удваивает — хранить
  учтённые id чеков или пересчитывать из сырых строк, решение — на строителе, с обоснованием);
  выдать список `qr_id` без `created_at_qr`.
- `private.crm_guest_since(g)` = самое раннее из: `g.created_at`, источники гостя
  (`crm_guest_origins.source_created_at`), `created_at_qr` и `first_check_at` всех связей
  гостя с QR. Пересоздать из 459.
- `crm_guest_publish_next` (из 431): при создании **нового** гостя из клиента QR (не при
  привязке к существующему) — пропускать клиента, у которого в `crm_guest_qr_stats` есть
  запись с `checks = 0` после завершённого полного прочтения накоплений заведения; пока
  накопления не прочитаны целиком — вести себя как сейчас.
- `public.crm_guest_qr_cleanup_preview(p_venue)` и `public.crm_guest_qr_cleanup(p_venue,
  p_expected integer)` (только `service_role`): гости, у которых нет источников Notion/Glide,
  нет резервов, заметок, знакомств, ручных правок анкеты (`local_data` пуст или только из
  QR-полей — определить по истории: были ли записи истории кроме `source_*`), есть связь с QR
  и по всем связям `checks = 0` после полного прочтения. Preview отдаёт число; cleanup
  удаляет, только если число совпадает с `p_expected`, пишет одну строку журнала.
- SQL-тесты в `supabase/tests/guest-merge.sql` (или новый `guest-qr-stats.sql`): since с
  датой QR и первым чеком; агрегаты не удваиваются при повторе; publish пропускает
  клиента без чеков; preview/cleanup не трогает гостя с Notion, с резервом, с правкой.

### Task 2: Чтение Quick Resto (полоса обработчика)

- Модуль `src/lib/guests/qr-stats.ts` (+ чистые функции разбора и агрегации с тестами
  `*.test.mts`): (а) даты регистрации — для `qr_id` без `created_at_qr`, пачкой до N запросов
  за тик (public API read, Basic); (б) накопления — полная выгрузка страницами (2 000 строк,
  перелогин back-office при 401, курсор страницы в состоянии), затем инкрементально: читать с
  начала (новые сверху) до строки с `regTime` ≤ курсора.
- Новая полоса в `/api/cron/sales-shifts` (три места), бюджет времени тика как у соседних.
- `docs/sales-shifts.md` — строка в таблице полос.

### Task 3: Интерфейс и справка

- Сводка гостя, блок «Quick Resto»: «Регистрация» (дата), «Чеков» (N), «Первый чек»,
  «Последний чек» — когда известны.
- Справка: откуда «С нами с»; что гости Quick Resto без чеков не заводятся.
