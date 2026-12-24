# Подключение Telegram и проверка чатов — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** сотрудник подтверждает Telegram кнопкой, видит, в какие чаты вступить; управляющий видит расхождения и убирает из отдельного чата.

**Architecture:** вход через Telegram отдаёт браузеру подписанный токен, сервер проверяет подпись и пишет `profiles.telegram_id`. Заслон — в `(dashboard)/layout.tsx`. Участие в чатах бот проверяет `getChatMember` порциями на тике `/api/cron/candidates` и складывает в таблицу, экраны читают только её.

**Tech Stack:** Next.js 15, Supabase, Telegram Login (OIDC, RS256, проверка `node:crypto` без новых зависимостей), Bot API.

**Spec:** [`docs/superpowers/specs/2026-12-20-telegram-connect-and-chat-check-design.md`](../specs/2026-12-20-telegram-connect-and-chat-check-design.md)

## Global Constraints

- Тексты пользователю — по-русски; действия из браузера — `actionResult` / `unwrapAction`; `raise exception` — по-русски.
- Токен бота не покидает сервер. Репозиторий публичный: никаких токенов, ID чатов и людей в коде, тестах и документах.
- «Не проверить» никогда не считается «не состоит».
- Без настроенного входа и с выключенным переключателем всё работает как сейчас.
- Подтверждения — только `ConfirmDialog`; UI по `docs/design-system.md`; поля на телефоне не меньше 16px.
- Миграции: перед созданием проверить номер в `origin/main` и открытых PR (на 23.12.2026 свободен 536: 535 занят PR #732). `set search_path` в каждой функции, проверка GRANT/REVOKE.
- Миграция катится на прод **до** выкатки кода, который читает новые колонки.
- Каждый PR с видимыми изменениями обновляет `docs/handbook/`; изменения на станции — `src/content/station-news/`.
- PR — от `main`, мерж и выкатка только по команде владельца.

## Review Focus

1. Ни разу не вступавший: Telegram может ответить не `left`, а ошибкой `member not found`. Если бот администратор чата, это «не состоит», иначе вся проверка покажет «не проверить» (тест в задаче 5; настоящий ответ снять в задаче 5).
2. Прежний ID был вписан с ошибкой и принадлежит коллеге: при подключении своего аккаунта коллегу убирать из чатов нельзя (тест в задаче 3).
3. Telegram не отвечает или бота удалили из чата: прежний статус «состоит» не должен превратиться в «не вступил» (задача 5).
4. Уволенный и принятый заново, бывший подменный: его же старый ID не считается «занят другим» (задача 2).
5. Заслон включён, а бота отключили или сменили: никто не должен остаться запертым (задача 4).

## Порядок

PR 0 — задача 1 (проба). Дальше только после её успеха. PR 1 — задачи 2–4. PR 2 — задачи 5–7. PR 3 — задача 8.

---

### Task 1: Проба входа через Telegram (PR 0)

**Files:**
- Create: `public/telegram-login-test.html` (временный; `*.html` не проходит через middleware)

**Interfaces:**
- Produces: записанные в этот план факты — адрес библиотеки, параметры запуска, поля токена, ответ `getChatMember` для невступавшего.

- [ ] **Step 1:** прочитать https://core.telegram.org/widgets/login и сделать страницу: `client_id` из строки запроса, кнопка входа с запросом права писать пользователю, на экране — `id`, `iss`, `aud`, `exp` из полученного токена. Токен никуда не отправляется.
- [ ] **Step 2:** PR; после команды владельца — мерж и выкатка.
- [ ] **Step 3 (владелец):** @BotFather → @ChillingHelperBot → Login Widget → добавить `https://sheerly.app`, сообщить Client ID.
- [ ] **Step 4:** пройти вход: Safari на iPhone, Chrome на Android, приложение, установленное на экран. Ожидается: `id` равен Telegram ID владельца из карточки, `iss` = `https://oauth.telegram.org`.
- [x] **Step 5:** отменён: приём сообщений в n8n владелец отключил.
- [ ] **Step 6:** с прод-сервера `curl -sS -o /dev/null -w '%{http_code}' https://oauth.telegram.org/.well-known/openid-configuration` → `200`.
- [ ] **Step 7:** снять ответ `getChatMember` для человека, которого в чате никогда не было, и дописать факты сюда. Не прошли пункты 4–5 — остановиться и вернуться к владельцу с вариантом отдельного бота.

---

### Task 2: Проверка токена и запись ID

**Files:**
- Create: `src/lib/telegram-login/verify.ts`, `src/lib/telegram-login/verify.test.mts`
- Create: `supabase/migrations/536_telegram_login.sql`, `supabase/tests/telegram-login.sql`
- Delete: `public/telegram-login-test.html`

**Interfaces:**
- Produces: `verifyTelegramToken(token: string, opts: { clientId: string; keys: JsonWebKey[]; nowSeconds: number }): { id: string } | null`
- Produces: колонки `organization_telegram_settings.login_client_id text`, `require_telegram boolean not null default false`

- [ ] **Step 1:** тест. Ключи — `generateKeyPairSync("rsa")`, токен подписывается в тесте. Случаи: верный → `{ id: "987654321" }` (числовое `id` приводится к строке); чужая подпись, `aud` ≠ `clientId`, `iss` ≠ `https://oauth.telegram.org`, `exp` ≤ `nowSeconds`, `alg: "none"`, нет `id`, `id` длиннее 15 цифр → `null`.
- [ ] **Step 2:** `node --test --experimental-strip-types src/lib/telegram-login/verify.test.mts` → FAIL.
- [ ] **Step 3:** реализовать: только `RS256`, ключ по `kid`, `createPublicKey({ key, format: "jwk" })`.
- [ ] **Step 4:** тест → PASS.
- [ ] **Step 5:** миграция: две колонки; триггер на `profiles` (SECURITY DEFINER), который отклоняет смену `telegram_id`, когда `auth.uid() = new.id` и хотя бы в одной организации этого человека задан `login_client_id`: «Telegram подключается кнопкой «Подключить Telegram»». Чужие карточки и service role не затрагивает.
- [ ] **Step 6:** SQL-тест на те три случая (отклоняет свой; пропускает без настройки; пропускает управляющего на чужой карточке), прогнать на локальной базе.
- [ ] **Step 7:** commit.

---

### Task 3: «Подключить Telegram» и настройка

**Files:**
- Create: `src/lib/telegram-login/link.ts`, `link.test.mts`, `actions.ts`; `src/components/telegram/connect-button.tsx`
- Modify: `settings/integrations/telegram/{page.tsx,actions.ts,telegram-settings.tsx}`; `profile/_components/profile-settings-page.tsx`; `onboarding/_components/step-profile.tsx` и путь `onboarding/employee`; `src/lib/home/my-todo-text.ts` (+ тест); `src/lib/audit/` (фраза `staff.telegram.connected`)

**Interfaces:**
- Consumes: `verifyTelegramToken`.
- Produces: `planTelegramLink(input: { next: string; current: string | null; takenBy: string[]; userId: string }): { error: string } | { write: boolean; removeOld: string | null }` — `takenBy` = id людей, у которых `next` или `current` записан, в виде `"next:<id>"`, `"current:<id>"`.
- Produces: `connectTelegram(token: string)` → `{ telegramId: string; warning: string | null }`; `saveTelegramLogin({ clientId: string; require: boolean })`; `<ConnectTelegramButton clientId={string} connected={boolean} />`.

- [ ] **Step 1:** тест `planTelegramLink`: новый ID → `write: true, removeOld: null`; тот же → `write: false`; другой → `removeOld: current`; `next` занят другим → `error: "Этот Telegram уже подключён у другого сотрудника"`; `current` записан ещё и у коллеги → `removeOld: null`.
- [ ] **Step 2:** FAIL → реализовать → PASS.
- [ ] **Step 3:** `connectTelegram`: ключи Telegram с кэшем на час; «занят» считается по действующим сотрудникам организации и подменным (действующим и с незавершённым увольнением), не считая своей подменной карточки; запись admin-клиентом; `removeOld` → `removeFromChatsJournaled` с `eventKey: relink:<userId>:<ms>`, его ошибка превращается в `warning` и не отменяет подключение; `writeAuditEvent` со старым ID в `details`.
- [ ] **Step 3а (по ревью задачи 2):** импорт из Quick Resto (`onboarding/actions.ts`) не пишет `telegram_id` существующим профилям там, где вход настроен, и нигде не затирает значение пустым. Мастер и профиль при настроенном входе не передают `telegram_id` вовсе, иначе триггер отклонит всё сохранение (свой профиль, мастер сотрудника, своя карточка управляющего). `verifyTelegramToken` ждёт `nowSeconds` в секундах. Токен старше 10 минут по `iat` не принимать.
- [ ] **Step 4:** настройки (только владелец): поле Client ID и переключатель «Требовать подключение Telegram». Включить можно, только если у самого владельца `telegram_id` получен кнопкой (есть запись `staff.telegram.connected`). Смена токена бота очищает оба поля.
- [ ] **Step 5:** где вход настроен, поле ввода в профиле и мастере сотрудника заменить кнопкой; пункт «Укажите Telegram ID» оставить, `href: "/profile"`, подпись «Подключите Telegram — вас пригласят в чаты».
- [ ] **Step 6:** справка: `docs/handbook/settings/`, `docs/handbook/people/index.md`. `pnpm exec tsc --noEmit && pnpm lint`; commit.

---

### Task 4: Заслон

**Files:**
- Create: `src/lib/telegram-login/gate.ts`, `gate.test.mts`; `src/app/(onboarding)/connect-telegram/page.tsx`
- Modify: `src/app/(dashboard)/layout.tsx`; `src/components/shared/workstation/station-person.tsx`; `src/content/station-news/`

**Interfaces:**
- Produces: `needsTelegram(s: { telegramId: string | null; orgs: { requireTelegram: boolean; loginClientId: string | null; hasBot: boolean }[]; station: boolean; impersonating: boolean }): boolean`

- [ ] **Step 1:** тест: нет ID и есть организация с `require + clientId + bot` → `true`; ID есть, станция, просмотр за другого, нет бота, нет `clientId`, выключено, пробелы вместо ID при выключенном → `false`; пробелы вместо ID при включённом → `true`.
- [ ] **Step 2:** FAIL → реализовать → PASS.
- [ ] **Step 3:** layout: `redirect("/connect-telegram")`; организации — все, где у человека действующая роль; сбой чтения настроек не запирает. Страница вне `(dashboard)`: кнопка, «Выйти», после подключения — на `/dashboard`; кому не нужно — сразу туда же.
- [ ] **Step 4:** на станции в подвале меню — строка «Подключите Telegram с телефона» тому, у кого ID нет и вход настроен; мелочь в station-news (без картинки).
- [ ] **Step 5:** проверить в браузере локально: включено/выключено, новый по приглашению, станция. Справка; `tsc`, lint; commit; PR 1.

---

### Task 5: Проверка участия

**Files:**
- Create: `supabase/migrations/<следующий>_telegram_chat_memberships.sql`; `src/lib/telegram-chats/check.ts`, `check.test.mts`, `worker.ts`
- Modify: `src/app/api/cron/candidates/route.ts`

**Interfaces:**
- Consumes: `classifyChatMember`, `chatsForRole`.
- Produces: таблица `telegram_chat_memberships(account_id, person_id uuid, chat_id text, status text check in ('member','absent','unknown'), checked_at timestamptz, primary key (account_id, person_id, chat_id))`, без прав у anon/authenticated.
- Produces: `classifyForCheck(res, botSeesChat: boolean): MemberStatus`; `mergeStatus(prev: MemberStatus | null, next: MemberStatus): MemberStatus`; `dueChecks(people: CheckPerson[], chats: ChatRow[], rows: MembershipRow[], now: number, limit: number): { personId: string; telegramId: string; chatId: string }[]`, где `CheckPerson = { personId: string; telegramId: string | null; roleIds: string[] }`; `processChatChecks(opts: { deadline: number; personId?: string }): Promise<{ checked: number }>`

- [ ] **Step 1:** тест: `member not found` при `botSeesChat` → `absent`, без него → `unknown`; `user not found` → `unknown`; `mergeStatus("member","unknown")` → `"member"`, `mergeStatus(null,"unknown")` → `"unknown"`; `dueChecks`: без строки — сразу; положенный чат не `member` старше часа — да, 59 минут — нет; прочие старше суток — да; без ID — никогда; не больше `limit`, сначала самые давние.
- [ ] **Step 2:** FAIL → реализовать → PASS.
- [ ] **Step 3:** миграция и `worker.ts`: люди — действующие сотрудники и подменные с ID, которым есть запись приглашения в `staff_telegram_actions`; `botSeesChat` — один `getOwnMembership` на чат за проход; не больше 30 проверок за тик.
- [ ] **Step 4:** вызвать из cron перед `processActCreationJobs` с `deadline: startedAt + 30_000`; ошибка проверки не роняет тик.
- [ ] **Step 5:** `tsc`, lint, commit.

---

### Task 6: «Вступите в чаты» у сотрудника

**Files:**
- Create: `src/app/(dashboard)/profile/chats/{page.tsx,actions.ts}`; `src/lib/people/invite-link.ts`
- Modify: `src/lib/people/chat-invites-core.ts`; `src/lib/home/{my-todo.ts,my-todo-text.ts}` (+ тест)

**Interfaces:**
- Consumes: `telegram_chat_memberships`, `processChatChecks`.
- Produces: `issueInviteLink(db, bot, a: { accountId: string; userId: string; chatId: string; name: string; telegramId: string; eventKey: string }): Promise<string>` — вынесено из `runChatInvites` (снять блокировку, одноразовая ссылка, запись в журнал); действия `getMyChatLink(chatId, fresh: boolean)` и `recheckMyChats()`; `MyTodo.key` получает `"chats"`.

- [ ] **Step 1:** тест `myTodos` с числом не вступивших: 3 → «Вступите в чаты», «осталось 3», `href: "/profile/chats"`; 0 → пункта нет; «unknown» в счёт не идут.
- [ ] **Step 2:** FAIL → реализовать → PASS; существующий `chat-invites-core.test.mts` остаётся зелёным после выноса.
- [ ] **Step 3:** страница по макету спеки. Действия работают только с собой и только с чатом своей должности; `fresh` отзывает прежнюю ссылку этого чата; `recheckMyChats` не чаще раза в 30 секунд.
- [ ] **Step 4:** проверить на ширине телефона; справка; commit.

---

### Task 7: Таблица «Чаты» и карточка

**Files:**
- Create: `src/app/(dashboard)/people/staff/chats/{page.tsx,actions.ts}`; `src/lib/telegram-chats/summary.ts`, `summary.test.mts`
- Modify: `src/components/shared/nav-sections.ts`; `people/staff/[userId]/page.tsx`; `staff-detail-page.tsx`; `src/components/people/staff-chat-invites.tsx`

**Interfaces:**
- Consumes: `CheckPerson`, `MembershipRow`, `ChatRow`, `processChatChecks`.
- Produces: `chatSummary(person: CheckPerson, chats: ChatRow[], rows: MembershipRow[]): { missing: string[]; extra: string[]; unknown: string[]; blocked: "no-id" | null; checkedAt: string | null }`

- [ ] **Step 1:** тест: положенный `absent` → `missing`; `member` не по должности → `extra`; `unknown` и непроверенный → `unknown`, не в `missing`; без ID → `blocked: "no-id"`, списки пусты; архивный чат не учитывается.
- [ ] **Step 2:** FAIL → реализовать → PASS.
- [ ] **Step 3:** пункт меню «Чаты» (`people.edit_staff`); таблица по людям активного заведения, по умолчанию только с расхождениями; «Проверить сейчас»; тот же список в карточке. Право проверяется в загрузчике и в действиях.
- [ ] **Step 4:** проверить в браузере; справка; `tsc`, lint; commit; PR 2.

---

### Task 8: Убрать из отдельного чата

**Files:**
- Modify: `people/staff/chat-invites-actions.ts`; `src/components/people/staff-chat-invites.tsx`; `src/lib/people/termination-telegram.ts` (+ тест)

**Interfaces:**
- Consumes: `removeFromTelegramChats` с одним чатом.
- Produces: `removeStaffFromChat(userId: string, chatId: string)`; `removalErrorText(detail: string | null): string`

- [ ] **Step 1:** тест: ответы Telegram про владельца и администратора чата (`can't remove chat owner`, `user is an administrator of the chat`) → «Владельца и администраторов чата убрать нельзя»; прочее английское → «Telegram не убрал участника».
- [ ] **Step 2:** FAIL → реализовать → PASS.
- [ ] **Step 3:** действие: `people.edit_staff`, человек и чат из своей организации, отозвать ссылки этого чата, исключить, записать журнал (`staff.chats.removed` с названием чата), обновить строку участия.
- [ ] **Step 4:** «Убрать» у каждого чата со статусом «состоит», `ConfirmDialog` `destructive`; в подтверждении — что сотрудник сам не вернётся (решение 24.12.2026: ставится запрет в `telegram_chat_blocks`). Справка; `tsc`, lint; commit; PR 3.

---

## Дополнение 24.12.2026 (спека — «Дополнение 24.12.2026»)

### Task 9: приглашение в один чат и подпись

- `inviteStaffToChat(userId, chatId)` в `chat-invites-actions.ts`: `people.edit_staff`; сотрудник в активном заведении; чат положен по любой из его должностей (`chatStatuses`); отзыв прежних ссылок только этого чата; то же задание `chat_invites` с `chat_ids: [chatId]` и ключом `chat:<userId>:<chatId>:<время>`; отказ, если уже в очереди задание на все чаты или на этот же; журнал `staff.chat_invites.sent` с названием чата.
- `runChatInvites`: необязательный `chatIds`; чат, где `getChatMember` определённо «состоит», пропускается (запрет с него снимается); все чаты такие — одно короткое сообщение без кнопок.
- Кнопка «Пригласить» в `staff-chat-statuses.tsx`: `expected && state !== "member"`.
- `loadChatInvitesState`: ссылки с ключом `self:` не считаются.
- Тесты: в `src/lib/people` на `chatIds`, пропуск состоящих, «нет ответа — ссылка готовится», «везде состоит».

### Task 10: вкладка «Контакты»

- Блок «Контакты» карточки сотрудника — на своей вкладке после «Основного»; одна форма и одна полоса сохранения; ошибка поля открывает нужную вкладку; несохранённое переживает переключение.

### Task 11: строка на главной

- `AttentionKind` `telegram_chats` (`people.edit_staff`) из `readNotJoined` (доска заведения без чатов с запретом управляющего); тексты в `attention-text.ts` с тестом.

Во всех задачах: справка `docs/handbook/people/index.md`, миграций нет, новые тексты по-русски.

---

## Дополнение 24.12.2026: расхождения, которые можно закрыть

### Task 12 (спека — одноимённое «Дополнение»)

- Миграция: таблица `telegram_chat_ignores` (account_id, person_id, chat_id — `*` значит человек целиком, created_by, created_at; PK по первым трём) с тем же доступом, что у `telegram_chat_blocks` (542): только сервер.
- Одно чистое правило расхождений (скрытое, убранные намеренно, должности без чатов) для таблицы, строки на главной и счётчика «Вступите в чаты»; тесты на него.
- Действия «скрыть / вернуть» (`people.edit_staff`, человек и чат из своей организации), журнал.
- Таблица: «✕» у чата, меню строки «Не следить за сотрудником», стандартная кнопка фильтров («Скрытые», «Все»).
- Убрать пункт меню; справка `docs/handbook/people/index.md`, `dashboard/index.md`.
