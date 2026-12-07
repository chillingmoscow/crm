# «Что нового» на станции — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (выбрано: делать в этой сессии, затем одно независимое ревью всей ветки).

**Goal:** окно со слайдами об обновлениях станции после входа по ПИНу.

**Architecture:** обновления — TS-файлы в `src/content/station-news/`, отбор — чистая функция, отметки просмотра — `private.station_news_seen` через две RPC из браузера, окно живёт в `WorkstationModeProvider`.

**Spec:** `docs/superpowers/specs/2026-12-03-station-whats-new-design.md`

## Global Constraints

- Тексты по-русски, без « · » и без обрезки многоточием.
- 30 дней по `date`; не больше 2 показов; автозакрытие 2 минуты.
- Картинка WebP до 200 КБ; MP4 до 1,5 МБ с WebP-заставкой.
- Миграция `503_station_news.sql` (497–499 в открытых PR, 500–502 — план «Резервов»).
- Репозиторий публичный: в медиа только выдуманные данные.

## Review Focus

- Приложение выкачено раньше миграции или RPC упала → окна нет, станция работает.
- Цифра ПИНа при открытом окне → «Отметить приход» с этой цифрой, окно закрыто.
- Сменился человек за станцией → чужое окно и флаг не переезжают.
- Длинный текст на низком экране → прокрутка, кнопки видны.
- Неизвестный id в отметках (обновление удалено из репозитория) → не мешает отбору (тест в Task 1).

### Task 1: обновления и отбор

**Files:** `src/content/station-news/{types.ts,index.ts,index.test.mts,2026-12-07-whats-new.ts}`, `src/lib/workstation/news.ts`, `news.test.mts`, `.github/workflows/ci.yml`

**Produces:**
- `StationRelease = { id; date; slides?: { title; text; media?: StationMedia }[]; minor?: string[] }`, `StationMedia = { type: "image"; src; alt } | { type: "video"; src; poster; alt }`; `STATION_RELEASES: readonly StationRelease[]`.
- `SeenRow = { releaseId: string; shows: number; done: boolean }`; `NewsPage = { kind: "slide"; releaseId; title; text; media? } | { kind: "minor"; items: string[] }`; `NewsDeck = { ids: string[]; pages: NewsPage[] }`.
- `loginDeck(releases, seen, today: string): NewsDeck`, `menuDeck(releases, today): NewsDeck`, `parseSeen(data: unknown): SeenRow[] | null`.

- [ ] Тесты `news.test.mts`: 30 дней включительно (31-й нет), будущая дата показывается; `done` и `shows>=2` отсеяны, `shows=1` нет; порядок по `date`, затем `id`; мелочи всех обновлений одним последним слайдом; только мелочи — один слайд; пусто — `pages: []`; `menuDeck` берёт и досмотренные, а без свежих — самое последнее; чужой `releaseId` в `seen` не мешает; `parseSeen` на мусор — `null`.
- [ ] Тест `index.test.mts`: каждый `20*.ts` в папке есть в `STATION_RELEASES`; `id` = имя файла, формат `^\d{4}-\d{2}-\d{2}-[a-z0-9-]{1,60}$`; `date` = начало id; есть слайд или мелочь; файлы медиа существуют в `public/station-news/<id>/`, расширения и размеры в лимитах.
- [ ] Увидеть падение, реализовать, увидеть прохождение; строка в CI; commit.

### Task 2: миграция

**Files:** `supabase/migrations/503_station_news.sql`, `supabase/tests/workstation-news.sql`, `src/types/database.ts`

**Produces:** `station_news_state(): jsonb` (`[{releaseId,shows,done}]`), `station_news_mark(p_ids text[], p_event text): void`, `p_event` = `shown` | `done`, 1–50 id.

- [ ] SQL-тест по образцу `workstation-home.sql`: вне станции обе функции отказывают; `shown` дважды → `shows=2`; `done` → `done=true`, повтор безопасен; второй сотрудник чужих отметок не видит; неверный id и событие — отказ; `has_function_privilege` для `anon`/`service_role` — нет, таблица закрыта.
- [ ] Миграция (владелец как у `station_home_shift`, проверки прав в конце, как 488); применить локально; тест проходит; типы вручную; commit.

### Task 3: окно, меню, вход

**Files:** create `src/components/shared/workstation/station-news.tsx`, `station-news-slides.tsx`, `src/lib/workstation/news-flag.ts` + тест; modify `workstation-mode.tsx`, `station-person.tsx`, `sidebar.tsx`, `src/app/workstation/_components/pin-screen.tsx`, `src/middleware.ts`.

**Produces:** `markNewsDue(): void`, `takeNewsDue(now?): boolean` (ключ `ws_news_due`, годен 60 с, читается один раз); `useOpenStationNews(): (() => void) | null`; `StationSidebarNews({ collapsed })`.

- [ ] Тест флага: свежий — `true` один раз, старый и мусор — `false`.
- [ ] `pin-screen`: `markNewsDue()` только на успешном входе.
- [ ] `StationNews` (key = userId): флаг читается на монтировании; через 900 мс, если есть связь, нет открытых окон и не печатают, — `station_news_state`, `loginDeck`, открыть, `shown`. Ошибка — молча ничего. Дошли до последней страницы и «Понятно» (или закрыли на ней) — `done`.
- [ ] Окно: `Dialog`; «Позже» / «Назад» / «Дальше» / «Понятно», точки, стрелки, свайп; клик мимо не закрывает; цифра → закрыть и `openCheckIn(digit)`; 2 минуты без действий — закрыть; видео `muted loop autoPlay playsInline`, при «Уменьшить движение» — заставка.
- [ ] Кнопка «Что нового» над `SidebarFooter`; `.mp4` в исключениях matcher.
- [ ] `tsc`, `lint`, тесты; commit.

### Task 4: стенд, справка, правила

- [ ] Локальный стенд: вход по ПИНу, листание, «Позже» и повтор, цифра поверх окна, меню, телефон, тёмная тема, временное видео.
- [ ] `docs/handbook/org/workstations.md` (раздел «Что нового»), `docs/motion.md`, правило в `CLAUDE.md`; commit.
- [ ] Независимое ревью ветки, исправления, PR от `main` без мержа; в описании порядок выкатки: миграция, затем приложение.
