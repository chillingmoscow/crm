# Sheerly 🍸

Мультиаккаунтная CRM для заведений HoReCa. Модули: люди (сотрудники, кандидаты, зарплата, должности, подразделения), график работы, продажи (смены, статистика, допродажи), организация (юрлица, заведения, склады, журнал событий), финансы (счета, операции, «На разбор», повторяющиеся платежи, правила разнесения, статьи, контрагенты), номенклатура и документы учёта (акты инвентаризации, приходные накладные, списания), гости, база знаний (редактор в стиле Notion на BlockNote), уведомления. Основная внешняя интеграция — Quick Resto.

## Стек

- **Next.js 15** App Router (RSC + Server Actions) + **React 19** + **TypeScript 5 strict**
- **Supabase**: self-hosted на проде, локально через Supabase CLI / Docker. Auth, Postgres, Storage, Realtime через `@supabase/ssr`
- **UI**: shadcn/ui + Radix + Tailwind v3, иконки `lucide-react`
- **Редактор знаний**: BlockNote 0.49 поверх TipTap 3 / ProseMirror
- **Формы**: `react-hook-form` + `zod`
- **AI**: DeepSeek (KB slash-команды) + SiliconFlow embeddings (`Qwen/Qwen3-Embedding-0.6B`) — только серверно, через `openai` SDK с custom baseURL
- **DaData**: юрлица и адреса по ИНН — только серверно
- **Менеджер пакетов**: pnpm 9
- **Тесты**: нативный `node:test` (Node 22), файлы рядом с кодом `*.test.mts`; скрипт-тесты инвариантов в `scripts/test-*`; SQL-тесты в `supabase/tests/`

## Разработка

| Назначение | Команда |
|---|---|
| Dev-сервер (Turbopack) | `pnpm dev` |
| Прод-build | `pnpm build` (с `--max-old-space-size=4096`) |
| Lint | `pnpm lint` |
| Type-check | `pnpm exec tsc --noEmit` |
| Локальный Supabase (Docker) | `pnpm db:start` / `pnpm db:stop` / `pnpm db:status` |
| Сброс локальной БД (миграции + `supabase/seed.sql`) | `pnpm db:reset` |
| Новая миграция | `pnpm db:migrate <name>` (потом переименовать в `NNN_<name>.sql`) |
| Регенерация TS-типов | `pnpm regen:types` |
| Запуск одного теста | `node --test --experimental-strip-types <file>.test.mts` |

`.env.local` копируется из [`.env.local.example`](.env.local.example). CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) гоняет `tsc --noEmit`, `pnpm lint` и тесты инвариантов — это обязательный набор перед push'ем.

## Деплой

- Приложение собирается и выкатывается в **Coolify вручную** (Redeploy). Мерж в `main` прод не выкатывает.
- **Миграции БД не катятся автоматически** — применяются вручную по SSH в self-hosted Supabase после мержа.
- Отдельного stage-окружения нет.

## Документация

Карта всей документации — [`docs/README.md`](docs/README.md). Главное:

- [`CLAUDE.md`](CLAUDE.md) — архитектура, конвенции и грабли для разработчиков и AI-агентов
- [`docs/handbook/`](docs/handbook/) — пользовательская справка по модулям (обновлять в каждом PR с видимыми изменениями)
- [`docs/design-system.md`](docs/design-system.md) — источник истины по дизайну; токены, размеры и отступы не выдумываются
- [`docs/CONVENTIONS.md`](docs/CONVENTIONS.md) — чек-листы для новых сущностей (тенантность, архив)
- [`docs/CURRENT_TENANCY.md`](docs/CURRENT_TENANCY.md) — модель Account → LegalEntity → Venue и права
- [`BACKLOG.md`](BACKLOG.md) — отложенные фичи и решения

## Структура

```
src/
├── app/
│   ├── (auth)/           # вход, регистрация, восстановление пароля
│   ├── (onboarding)/     # первый вход: создание аккаунта, инвайты
│   ├── (dashboard)/      # приложение под аутентификацией, по модулю на папку
│   ├── api/              # cron, вебхуки, медиа, прокси DaData
│   └── invite/           # приём приглашения сотрудника
├── components/           # shared UI (shadcn/ui + свои компоненты)
├── lib/                  # доменная логика модулей, интеграции, supabase-клиенты
├── middleware.ts         # обновление Supabase-сессии на каждом запросе
└── types/                # database.ts (supabase gen types) и доменные типы

scripts/                  # фоновые воркеры, импорты, скрипт-тесты, бэкапы
supabase/
├── migrations/           # линейная нумерация NNN_*.sql
├── seed.sql              # тестовые данные для pnpm db:reset
└── tests/                # SQL-тесты по модулям
docs/                     # документация, см. docs/README.md
```

Мутации — через server actions; публичного API нет (см. [`BACKLOG.md`](BACKLOG.md) про условия, при которых к нему вернёмся).
