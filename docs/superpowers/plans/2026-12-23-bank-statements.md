# Банковские выписки: план этапа 1

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** выписки Сбера и Т‑Банка сами загружаются на проде, каждый день сверен с цифрами банка, о сбое и сроке ключей приложение предупреждает.

**Architecture:** операции банка живут отдельно от учёта (миграция 538). День читается целиком и записывается одной транзакцией вместе с оборотами и остатками, которые назвал банк. Загрузка — шаг общего `/api/cron/sales-shifts` после ответа тика.

**Tech Stack:** Next.js 15, Supabase, `node:https` с mTLS, `node:test`.

**Устройство:** [`docs/bank-statements-integration.md`](../../bank-statements-integration.md).

**Исполнение:** по порядку в одной сессии, затем независимое ревью всей ветки. Решение владельца 23.12.2026: «Начинай как считаешь нужным. Проверяй только каждый шаг».

## Global Constraints

- `transactions` и `bank_accounts.balance` не меняются.
- Платёжных методов нет, адреса банков зашиты в код, проверка сертификатов включена всегда.
- Ключи, тело ответа и адрес запроса не попадают в логи, журнал, черновики и браузер.
- Сумму не округляем и не угадываем: непонятный ответ останавливает загрузку дня.
- Доступ — только владелец. Тексты по-русски, действия через `actionResult` и `deploySafe`.
- Прод: миграция 538 применяется `psql -1` до выкатки кода.

## Что известно о банках (документация, 23.12.2026)

| | Т‑Банк | Сбер |
| --- | --- | --- |
| Цифры дня | `withBalances=true`: `balanceBegin`, `balanceEnd`, `credit`, `debit`, только на первой странице | `openingBalance`, `closingBalance`, `creditTurnover`, `debitTurnover`, `…TransactionsNumber` |
| Идентификатор | у операций 22:00–03:00 может смениться | устойчивость не описана |
| Проведение задним числом | до 3–4 дней | операции правят и удаляют, банк советует ежедневную сверку |
| Не готово | — | `202`, повтор через несколько минут |
| Предел | 20 запросов в секунду (счета — 6) | 5 в секунду |
| Ключи | токен | access 60 минут, refresh 180 дней и обновляется, прежний живёт ещё час; client secret 40 дней |

Не подтверждено и проверяется на живых данных: ответ Сбера за день без операций, влияние фильтра Т‑Банка на `balances`. `operationsCount` Т‑Банка в сверку не берём: неизвестно, входят ли в него блокировки.

## Review Focus

1. День без операций: Сбер может ответить 404. Пустым считаем только если обороты дня в сводке нулевые, иначе ошибка.
2. Идентификатор сменился: прежняя строка помечается пропавшей, сумма дня не удваивается.
3. Сбой сети сразу после обновления ключей Сбера: ключи сохраняются до следующего запроса, запись повторяется.
4. Банк повторил операцию на двух страницах: одинаковая — одна, разная под одним номером — ошибка.
5. Обработчик остановился: через 3 часа без успешного прохода статус «Не обновляется», а не «Работает».

## Задачи

### 1. База — `supabase/migrations/538_bank_statement_connections.sql`, `supabase/tests/bank_statements.sql`

- [x] Таблицы `bank_statement_connections`, `_operations` (`statement_day`, `removed_at`), `_days` (наши суммы, цифры банка, `problem`).
- [x] `bank_statement_{save,claim,recount,commit,fail,pause}`, только `service_role`; права проверяет сама миграция.
- [x] Тест проходит с откатом.

### 2. Чтение банков — `src/lib/integrations/banks/{normalize,providers,transport,types}.ts`

**Produces:** `fetchBankDay(provider, credentials, accountNumber, day, send?) → { operations, balance, totals: BankTotals }`; `BankTotals = { opening, closing, income, expense, income_count, expense_count }` (строки сумм или `null`); `BankError.kind: "access" | "temporary" | "data"`.

- [x] Тесты: цифры дня обоих банков; повтор операции; разные операции под одним номером; 404 Сбера при нулевых и ненулевых оборотах; вид ошибки по коду ответа.
- [x] Код, тесты зелёные.

### 3. Загрузка — `src/lib/integrations/banks/{sync,schedule,certificate}.ts`

**Produces:** `syncBankConnection(id?, force?)`, `runBankStatementsStep()`, `nextStep(day, today, syncFrom, deepReadOn) → { next, complete, deep }`, `certificateExpiry(pfx, passphrase) → string | null`.

- [x] Тесты `nextStep`: история по дню вперёд; после сегодняшнего дня — 4 дня назад, раз в сутки — 14; не раньше даты начала; ни один день не пропущен.
- [x] 401 Сбера: одно обновление ключей и повтор. Обновлённые ключи пишутся до следующего запроса, до трёх попыток.
- [x] Шаг тика: `after()`, бюджет 20 с, `isStopping()`. Старые `api/cron/bank-statements` и воркер удалить.

### 4. Состояние и сигналы — `src/lib/integrations/banks/health.ts`, `src/lib/home/attention{,-text}.ts`

**Produces:** `bankHealth(connection, problemDays, now) → { label, tone, alert: { text, urgent } | null }`.

- [x] Тесты: сбой доступа — сразу; временный — через 3 часа; нет успешного прохода 3 часа; день не сошёлся; ключ и сертификат — за 7 и 30 дней; на паузе молчит.
- [x] Пункт `bank_statements` в «Требует внимания» — только владельцу.

### 5. Экран — `settings/integrations/banks/`, `settings/integrations/page.tsx`, `src/lib/audit/format.tsx`

- [x] Карточка «Банки» в «Интеграциях»; экран на `IntegrationLayout`; форма в `EditDrawer`; сверка по дням за месяц, день раскрывается списком операций.
- [x] Журнал `integration.updated`, `provider: "bank"`: подключение, замена ключей, пауза.
- [x] Справка «?» и `docs/handbook/`.

### 6. Проверка

- [x] Типы, линт, тесты, SQL. Экран на стенде с выдуманными данными: светлая и тёмная тема, 375px.
- [x] Независимое ревью ветки, исправления.
- [ ] После ключей владельца: первая загрузка, сверка дня с кабинетом банка.
