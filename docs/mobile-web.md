# Мобильная веб-версия: грабли и решения

Источник правды по тому, как приложение ведёт себя на телефоне (в первую
очередь **iOS Safari**), и почему сделано именно так. Большинство пунктов
здесь — это уже пойманные баги, которые легко повторить заново, если не
знать про них. Перед правкой мобильной вёрстки (особенно тулбаров, таблиц,
сайдбара, инпутов) — пробегись по этому файлу.

Накоплено в ходе доводки раздела «Акты инвентаризации» на телефоне
(PR #424–#432), но правила общие для всего приложения.

> Мерж в `main` прод не выкатывает: деплой в Coolify запускается вручную
> (Redeploy). После каждого выката на телефоне нужен **Hard Refresh** (иначе
> виден старый кэш). Это не баг — просто всегда напоминаем об этом при проверке.

---

## 1. iOS Safari: горизонтальное переполнение → «чёрная/белая полоса справа»

**Симптом.** При отдалении (pinch-zoom out) справа от страницы виден пустой
кусок (чёрный в тёмной теме), страница масштабируется не на всю ширину
экрана. Значит layout viewport шире экрана — что-то распирает страницу по
горизонтали.

**Что НЕ работает.**
- `overflow-x: clip` на промежуточном контейнере (`<main>`). **Single-axis
  `overflow: clip` ненадёжен на iOS Safari** — он его игнорирует, полоса
  остаётся. (Проверено: `overflow-x-clip` на `<main>` в [`layout.tsx`](../src/app/(dashboard)/layout.tsx) полосу НЕ убрал.)
- Только `min-w-0` на флекс-цепочке — помогает от флекс-трапа (см. §3), но
  не от iOS-специфики, когда inline `min-width` шире экрана сам по себе
  расширяет layout viewport даже внутри scroll-контейнера.

**Что работает (canonical iOS-фикс).** `overflow-x: hidden` на `html` + `body`
(см. [`globals.css`](../src/app/globals.css), `@layer base`):

```css
html, body { overflow-x: hidden; }
```

Клампит ширину страницы к экрану. Широкие блоки (таблицы) скроллятся
**внутри** своих `overflow-x-auto` контейнеров. `hidden` (не `clip`) надёжен
на iOS.

**Но `hidden` на `body` ломает sticky.** `overflow` у `html` уходит вьюпорту, а
`hidden` на `body` делает scroll-контейнером сам `body` (`overflow-y` при этом
становится `auto`). Он растянут по содержимому и не скроллится, поэтому
`position: sticky` внутри него не срабатывает: шапки таблиц уезжают вместе со
страницей. Проверено замером: `thead` с `sticky top-0` при прокрутке окна на
900 px имел `top = −741`, после замены на `clip` — `top = 0`. Поэтому от 640 px
`body` получает `overflow-x: clip` (clip не создаёт scroll-контейнер):

```css
@media (min-width: 640px) { body { overflow-x: clip; } }
```

На телефоне (до 640 px) остаётся `hidden`: списки там показаны карточками,
закреплять нечего, а iOS-фикс не трогаем. Что должно быть на виду и на телефоне
(полоса «Сохранить», `SaveBar`), там `fixed`, а не `sticky`. На iPad новое правило действует и
**на устройстве не проверялось**: если вернётся полоса справа, порог нужно
поднять.

> Правило: страница никогда не должна скроллиться по горизонтали. Любой
> широкий контент (таблица) — в собственном `overflow-x-auto` контейнере.

---

## 2. iOS Safari: зум экрана при фокусе на `<input>`

**Симптом.** Тапнул в поле (поиск, ввод количества) — экран приближается
(зумится). Раздражает, особенно когда поле узкое.

**Причина.** iOS Safari автоматически зумит к полю, если у `<input>`
`font-size < 16px`.

**Фикс.** На мобильном делаем шрифт инпута ≥ 16px:

```tsx
className="... text-base sm:text-sm"  // 16px на мобильном, 14px на sm+
```

Это уже зашито в базовые `Input` и `Textarea` (`text-base md:text-sm`), так
что обычное поле формы ничего добавлять не нужно. Свой `<input>` вне этих
компонентов (поиск в тулбаре — [`table-controls.tsx`](../src/components/shared/table/table-controls.tsx),
поля коллекции базы знаний) — тот же приём, `text-base sm:text-sm`.

> НЕ чинить это через `<meta viewport maximum-scale=1 user-scalable=no>` —
> это убивает pinch-zoom и плохо для доступности.

---

## 3. Flexbox `min-width: auto` трап

**Симптом.** Широкий потомок (таблица, длинная строка) распирает родителя
шире экрана, хотя у него есть `overflow`.

**Причина.** У флекс-элементов по умолчанию `min-width: auto` — они не
ужимаются ниже min-content своего содержимого.

**Фикс.** `min-w-0` на флекс-элементах в цепочке до контента. В дашборде это
`SidebarInset` и вложенный `<main>` ([`layout.tsx`](../src/app/(dashboard)/layout.tsx)):

```tsx
<SidebarInset className="min-w-0">
  ...
  <main className="flex min-w-0 flex-1 flex-col overflow-x-clip">{children}</main>
```

> `min-w-0` — обязателен, но на iOS его НЕДОСТАТОЧНО против §1. Держим оба:
> `min-w-0` (правильно по флексу) + `overflow-x: hidden` на html/body
> (страховка для iOS).

---

## 4. Сайдбар на мобильном (shadcn `Sidebar` = `Sheet`)

На мобильном `<Sidebar>` рендерится как выезжающий `Sheet`, **внутри которого
живёт тот же `SidebarBody`**, что и на десктопе. Отсюда две ловушки.

### 4.1. Меню открывалось «иконками без подписей»
`SidebarBody` берёт `collapsed` из desktop-состояния (`state === "collapsed"`,
из cookie `sidebar_state`). В мобильном Sheet это состояние не должно
применяться — там всегда нужен развёрнутый вид.

```tsx
const { state, isMobile } = useSidebar();
const collapsed = state === "collapsed" && !isMobile; // !isMobile — ключ
```

### 4.2. Кнопка меню «не открывалась»
`SidebarBody` ремаунтится при каждом открытии Sheet'а. Эффект «закрыть меню
при переходе» срабатывал и на маунте → только что открытое меню сразу
закрывалось. Закрываем только при **реальной смене** `pathname`:

```tsx
const prevPathRef = useRef(pathname);
useEffect(() => {
  if (prevPathRef.current !== pathname) {
    prevPathRef.current = pathname;
    setOpenMobile(false);
  }
}, [pathname, setOpenMobile]);
```

Оба — в [`sidebar.tsx`](../src/components/shared/sidebar.tsx).

### 4.3. Переключатель заведения (`VenueSwitcher`) уезжал за край экрана
Та же ловушка `state === "collapsed"`: поповер открывался `side="right"` и
уходил за правый край (на мобильном сайдбар — Sheet слева). Фикс — тот же
`&& !isMobile` (на телефоне `side="bottom"`), плюс ширина поповера ограничена
вьюпортом: `w-[min(18rem,calc(100vw-1.5rem))]`. См.
[`venue-switcher.tsx`](../src/components/shared/venue-switcher.tsx).

> Общее правило: любое поповер-меню из мобильного сайдбара открывай **вниз**
> (`side="bottom"`), не вбок — иначе уедет за край Sheet'а.

---

## 5. Тулбар таблиц (`TableControls`) на мобильном

Файл: [`table-controls.tsx`](../src/components/shared/table/table-controls.tsx).
Общий компонент для всех таблиц (список актов, итоги, форма).

- **По умолчанию тулбар content-width и прижат вправо** (`justify-end`),
  чтобы кнопки стояли справа и делили строку с левым контентом (напр.
  «Черновик …» в форме заполнения). `w-full` включается **только когда
  открыт поиск** (`search?.open && "w-full sm:w-auto"`).
- **Поле поиска открывается отдельной строкой ниже** на мобильном:
  `order-last w-full` (а на `sm+` — слева фикс-шириной `sm:order-first
  sm:w-72`). На узких экранах рядом с иконками для поля нет места.
- **Адаптивные размеры кнопок-иконок**: `h-8 w-8` + иконка `3.5` на
  мобильном, `sm:h-9 sm:w-9` + иконка `4` на десктопе. Нужно, чтобы ряд
  контролов (вкл. текстовую «Обновить итоги») влезал в одну строку.
  Зона нажатия при этом 44×44 — класс `touch-target` (§15): видимая кнопка
  32px, невидимая область вокруг неё 44px; `gap-1.5` (6px) между кнопками
  ровно хватает, чтобы зоны не залезали на соседнюю кнопку.
- Шрифт инпута поиска — `text-base sm:text-sm` (см. §2).

Дополнительно по ширине ряда на узких экранах: страница итогов использует
`px-4` (а не `p-6`) и `gap-1.5` между контролами — чтобы ряд кнопок помещался
в одну строку. На очень узких (~≤375px) текстовая кнопка всё равно может
перенестись — там физически не хватает места.

### Менеджер столбцов: всплывающая подсказка «Сбросить»
Radix Popover автофокусит первый фокусируемый элемент; Radix Tooltip
раскрывается по фокусу → подсказка «Сбросить» всплывала при каждом открытии
поповера. Решение — **текстовая кнопка вместо иконки + Tooltip**
([`table-column-manager.tsx`](../src/components/shared/table/table-column-manager.tsx)).

### Правило: весь ряд контролов — в одну строку (адаптивно)
Цель — чтобы ряд (иконки + primary-кнопка) помещался в одну строку даже на
узких экранах:
- Иконки-контролы — `h-8` на мобильном, `sm:h-9` (см. выше).
- Primary split-кнопка (`TableSplitButton`) — тоже адаптивная: `h-8` +
  компактные `px-2.5 text-xs` на мобильном, `sm:h-9 sm:px-3 sm:text-sm`. См.
  [`table-split-button.tsx`](../src/components/shared/table/table-split-button.tsx).
- Подписи кнопок — короткие (напр. «Синхронизировать», без «QR»).
- Страница списка использует `px-4` на мобильном (как итоги), чтобы дать ряду
  больше ширины.

---

## 6. Таблицы с горизонтальным скроллом на мобильном

Пример — таблица «Итоги» ([`results-table.tsx`](../src/app/(dashboard)/documents/inventory/%5Bid%5D/results/_components/results-table.tsx)).

На узких экранах колонки `table-fixed` схлопываются и контент наезжает (напр.
название позиции на чекбокс). Поэтому:

```tsx
<div className="overflow-x-auto rounded-lg border bg-card md:overflow-x-visible">
  <table
    className="w-full table-fixed md:!min-w-0"
    style={{ minWidth: `${table.getTotalSize()}px` }}  // естественная ширина = сумма колонок
  >
```

- **Мобильный**: `overflow-x-auto` + `minWidth = сумма ширин колонок` → таблица
  держит естественную ширину и скроллится вбок. Колонки не схлопываются.
- **Десктоп (md+)**: `md:overflow-x-visible` + `md:!min-w-0` снимает inline
  `minWidth` → таблица вписывается в контейнер (как было), sticky-шапка
  работает. `!important` (`md:!min-w-0`) нужен, чтобы перебить inline-стиль.
  Без снятия minWidth на узком десктоп-окне таблица переполняла бы карточку
  без скролла (поймал Codex P1).

**Trade-off**: на мобильном sticky-шапка таблицы не липнет (контейнер скролла
её «ловит»). Это осознанный компромисс ради горизонтального скролла.

> Это исключение из правила дизайн-системы «телефон — карточки без
> горизонтальной прокрутки»: оно действует только для таблицы «Итоги» акта
> (и записано в `docs/design-system.md`). Новые списки на телефоне — карточки
> `DataTable` (`TableMobileCards`).

> Глобальный `overflow-x: hidden` на html/body (§1) при этом гарантирует, что
> широкая таблица не распирает саму страницу.

---

## 7. Bulk-бар выделения (`TableBulkBar`)

Файл: [`table-bulk-bar.tsx`](../src/components/shared/table/table-bulk-bar.tsx).

На мобильном много кнопок действий не влезает в строку, счётчик «Выбрано N»
зажимался. Решение:
- Плавающий бар на мобильном — **вертикальная раскладка** (`flex-col`):
  счётчик сверху, кнопки снизу. На `sm+` — одна строка (`sm:flex-row`).
- Кнопки действий **переносятся** (`flex-wrap`) на мобильном, на десктопе —
  в строку со скроллом (`sm:flex-nowrap sm:overflow-x-auto`).
- Кнопкам действий добавлены **иконки** (Пересорт/Не учитывать/… ) для
  компактности и наглядности — см. вызов в `results-table.tsx`.

---

## 7.5. Пагинация (`TablePagination`)

На мобильном раскладка пагинации — **одна строка** (`flex flex-wrap
items-center justify-between`), а не два ряда. Подпись сокращена до «Строк:»
(было «Строк на странице:»), диапазон «1-N из M» убран (страница и так
показывает «Стр. X из Y»). Стрелки — с `aria-label` «Предыдущая страница» /
«Следующая страница» и `touch-target`. См.
[`table-pagination.tsx`](../src/components/shared/table/table-pagination.tsx).

---

## 8. Производительность: «ленивые» чекбоксы в таблице

**Симптом.** Чекбоксы выделения выделялись с задержкой.

**Причина.** `renderSelectCell` зависел от `selectedIds` → на каждый клик
пересобирался `columnsConfig` → `stateColumns` → `useTableState` (с эффектами
персиста колонок). Тяжёлый каскад на каждый тап.

**Фикс.** Читать выбор через `ref`, чтобы рендер ячейки не зависел от
`selectedIds`, и колонки оставались стабильными:

```tsx
const selectedIdsRef = useRef(selectedIds);
selectedIdsRef.current = selectedIds;            // обновляем каждый рендер
// в renderSelectCell: checked={selectedIdsRef.current.has(item.id)}
// deps useCallback: [activeResortItemByItemId, adjustLocked]  // без selectedIds
```

> Общий принцип: не завязывай определение колонок TanStack на часто меняющийся
> стейт (выбор строк) — иначе каждый клик ребилдит всю таблицу.

---

## 9. Уведомления (колокольчик)

[`notification-bell.tsx`](../src/components/shared/notification-bell.tsx).

Узкий dropdown некрасиво вылезал на телефоне. Решение —
**оверлей на весь экран на мобильном**, привязанный dropdown на десктопе:

```tsx
className={cn(
  "fixed inset-0 z-50 flex flex-col bg-background",                 // mobile: full-screen
  "sm:absolute sm:inset-auto sm:right-0 sm:top-full sm:mt-2 sm:h-auto sm:w-[400px] sm:overflow-hidden sm:rounded-[10px] sm:border sm:shadow-md",
)}
```

Плюс кнопка закрытия (×), видимая только на мобильном (`sm:hidden`) — на
десктопе закрывается кликом вне. Список — `flex-1 overflow-y-auto sm:max-h-[480px]`.

---

## 10. Форма заполнения акта

[`document-editor.tsx`](../src/app/(dashboard)/documents/inventory/%5Bid%5D/_components/document-editor.tsx).

- **Длинные названия позиций не обрезаются** — перенос по словам
  (`min-w-0 break-words`, не `truncate`). Строка растёт по высоте, фото и
  поле ввода остаются по центру.
- Позиции собраны **по категориям** со счётчиком «N из M»
  ([`form-groups.ts`](../src/lib/inventory/form-groups.ts)); при своей сортировке
  — одним списком. Артикула в строке нет.
- Поле количества высотой 48px, единица измерения внутри поля. Показываем
  запятую, принимаем и точку. Enter ведёт в следующее пустое поле.
- По тапу на фото — попап с увеличенным изображением (Dialog).
- Sticky-«шапка» формы с компактными отступами при прокрутке.

---

## 11. Формат количества

[`amount.ts`](../src/lib/format/amount.ts) → `formatQuantityAmount`.

Целые количества показываем **без хвостовых нулей**: «93 шт», а не «93,0 шт».
Дробные (литры/кг) — до `scale` знаков: «13,5 л». Покрыто тестами
[`amount.test.mts`](../src/lib/format/amount.test.mts).

---

## 12. Производительность загрузки

- **Скелетон-лоадер** при открытии акта ([`[id]/loading.tsx`](../src/app/(dashboard)/documents/inventory/%5Bid%5D/loading.tsx)) — навигация не выглядит «зависшей» на тяжёлой странице.
- **Фото — постоянным адресом** `mediaUrl()` (`src/lib/storage/media.ts`,
  маршрут `/api/media`, кэш браузера на месяц), а не подписанной ссылкой:
  подпись меняется на каждый заход, и телефон качает фото заново. Прежняя
  батч-подпись `createSignedUrls` для картинок больше не используется.
- **AI-подсказки пересорта — по кнопке** (синяя иконка-палочка в тулбаре), а
  не синхронно в RSC-рендере — не блокируют первый paint итогов.

---

## 13. База знаний — редактор на мобильном

[`knowledge/layout.tsx`](../src/app/(dashboard)/knowledge/layout.tsx), [`knowledge/[slug]/page.tsx`](../src/app/(dashboard)/knowledge/%5Bslug%5D/page.tsx).

- **Шапка страницы БЗ**: на телефоне пути и метки «Сохранено» нет — вместо
  них кнопка «Страницы» (дровер с деревом; до 640px — только значок),
  действия и колокольчик; **второй строки шапки нет**. На desktop — путь и
  «Сохранено» в одной строке, «Страниц» нет — есть боковое дерево.
- **Ширина верхней строки на 375px** (27.11.2026): значки справа не
  сжимаются (`shrink-0`), поэтому строка должна помещаться целиком: в базе на
  телефоне поля шапки `px-4`, значки 36px стоят без зазора, «Страницы» — только
  значок (`max-sm`), у чипа «Заблокировано» — только замок. Правая группа
  прижата `ml-auto`, а не пустым `flex-1`-блоком: тот добавлял лишний `gap`.
  Новый значок в шапку базы — проверить на 375px с заблокированной страницей:
  колокольчик должен кончаться не правее 359px.
- **Ручка-перетаскивание блока** (6 точек, BlockNote side menu) вылетает
  влево от текста, а `body { overflow-x: hidden }` (§1) режет такой вылет.
  Сейчас колонка документа — `max-w-[720px]`, с md — `md:max-w-[800px]
  md:px-10` (свои поля по 40px под ручку, чтобы на узком окне она не
  налезала на дерево). На телефоне своих полей у колонки нет — при правке
  ручки проверить на 375px, что она не обрезается у края.

- **Брейкпоинт** мобильный/десктоп — Tailwind `sm` (640px) для большинства
  адаптивных правил; `md` (768px) — для табличных решений (скролл/overflow).
- **Размеры иконок-кнопок**: `h-8` + svg `3.5` на мобильном → `sm:h-9` +
  svg `4`.
- **Инпуты**: `text-base` (16px) на мобильном против iOS-зума.
- **Страница никогда не скроллится по горизонтали** — широкий контент в
  своём `overflow-x-auto`; гарантия — `overflow-x: hidden` на html/body.
- **iOS reliability**: `overflow-x: hidden` ✅, single-axis `overflow: clip` ❌.
- **Кликабельная карточка + портал-меню**: на тач закрытие меню (Radix
  DropdownMenu) оставляет «призрачный» `click`, который падает на карточку
  под меню → лишняя навигация. Подавляй навигацию ~500мс после закрытия меню
  (через `onOpenChange` + `ref` с таймстампом). `TableRowMenu`
  ([`table-row-menu.tsx`](../src/components/shared/table/table-row-menu.tsx))
  прокидывает для этого `onOpenChange`; карточки `DataTable` его используют.
- **`100vh` на мобильном Safari переоценивает высоту** (учитывает адресную
  строку). Для full-height скролл-контейнеров (Sheet/дроверы) используй
  `flex flex-col` + `flex-1 min-h-0 overflow-y-auto`, а не `h-[calc(100vh-…)]`
  — иначе нижняя часть уходит за экран. Пример —
  [`kb-mobile-tree-drawer.tsx`](../src/app/(dashboard)/knowledge/_components/kb-mobile-tree-drawer.tsx).
- **Мобильный `Sheet`/дровер**: `onOpenAutoFocus={(e) => e.preventDefault()}`,
  чтобы автофокус первого элемента не раскрывал его `Tooltip` (та же причина,
  что у поповера столбцов, §5).
- **Карточка-строка в списке** (мобильный аналог таблицы): данные — по
  отдельным строкам (№/дата/статус → комментарий → склад+итог → исполнитель →
  проверяющий). Денежный итог — одно нетто-число со знаком и цветом, как в
  десктоп-таблице (не «−X / +Y»).
- **Кастомные slash/suggestion-меню (BlockNote) на touch**: десктоп-only
  hover-обвязка (per-item wrapper с `onMouseEnter/Leave` + таймер +
  портал-тултип) ломает тап по пункту (меню не срабатывает, повторные тапы →
  подвисание/перезагрузка). На touch (`matchMedia("(hover: none)")`) рендери
  пункт как **дефолтный** `Components.SuggestionMenu.Item` — дефолтное меню
  BlockNote на мобильном работает. Пример —
  [`kb-slash-menu.tsx`](../src/app/(dashboard)/knowledge/_components/kb-slash-menu.tsx).
- **iOS не синтезирует `click` по тапу на `<div>` без `cursor: pointer`**:
  React вешает `onClick` делегацией на корень (не inline `onclick`), и iOS
  Safari для таких неинтерактивных элементов синтезирует `click` только при
  наличии pointer-курсора (либо нативно-кликабельного тега). BN-shadcn рендерит
  пункт slash-меню как `<div class="cursor-default">` → тап «не реагировал»
  даже после перехода на дефолтный Item (выше). Фикс — `cursor: pointer` на
  `.bn-suggestion-menu .bn-suggestion-menu-item` (globals.css). Тот же приём
  применим к любому tap-таргету-`<div>` с делегированным `onClick`.
- **Шорткат-подсказки в меню — прятать на touch**: BN рендерит keyboard-badge
  (`div[data-position="right"]` с `<Badge>`) в пунктах slash-меню; на мобильном
  клавиатуры нет — это шум. Прячем под `@media (hover: none), (pointer: coarse)`.
  Аналогично — пункт «Горячие клавиши» в меню профиля сайдбара (`hidden md:flex`).
- **Floating formatting-toolbar (BlockNote) не влезает на узком экране**: кнопок
  больше ширины viewport'а → flex-row сжимал их внахлёст и тулбар вылезал за
  край. Решение как в Word — одна строка с горизонтальным скроллом:
  `max-width: calc(100vw - 16px)` + `flex-wrap: nowrap` + `overflow-x: auto` на
  `.bn-formatting-toolbar`, `flex-shrink: 0` на прямых детях (`> *`), под
  `@media (max-width: 768px)`. Поповеры (стиль/палитра) идут Radix-порталом в
  body — overflow тулбара их не режет. Пример — globals.css §«Formatting toolbar».
- **Hover-preview ссылок на touch ломает навигацию (двойной тап + «залипание»)**:
  [`kb-link-preview.tsx`](../src/app/(dashboard)/knowledge/_components/kb-link-preview.tsx)
  слушает `mouseover` на document и показывает превью KB-ссылки. На iOS первый
  тап по ссылке эмулирует `mouseover` (превью), а навигация — лишь на ВТОРОЙ
  тап; вдобавок `mouseout` на touch не приходит → превью «залипает» поверх
  страницы. Фикс — на coarse-pointer не вешать listener вовсе (ранний `return`
  в эффекте по `matchMedia("(hover: none), (pointer: coarse)")`). Узлы дерева и
  ссылки открываются с первого тапа. Общий принцип: **любой hover-only UI
  (превью, тултипы по `mouseover`) гасить на тач.**
- **Зум при фокусе на полях логина**: см. §2. На странице входа кастомный
  `<input>` имел `text-sm` (14px) → iOS зумил. Фикс — `text-base sm:text-sm`
  ([`login/page.tsx`](../src/app/(auth)/login/page.tsx)).

### «Мобильный режим» редактора — единый touch-слой

Вместо точечных заплаток iOS-багов редактора вводим **один сигнал touch** и на
нём переключаем interaction-слой с десктопного (floating-UI, hover, drag) на
touch-нативный.

- **Единый сигнал**: хук `useCoarsePointer()` в
  [`src/hooks/use-mobile.tsx`](../src/hooks/use-mobile.tsx) — `matchMedia("(hover: none), (pointer: coarse)")`,
  **синхронно корректен на mount'е** (lazy-`useState`; важно для mount-only
  пропсов вроде `autoFocus`) + реактивен по `change`. Гейт по **input-mode**, а
  НЕ по ширине (тач-планшет > 768px тоже тач). Все инлайновые matchMedia
  (slash-меню, меню колонки/вида, link-preview) сконсолидированы на него.
- **Свой тулбар форматирования вместо плавающего BN** на touch
  ([`src/components/knowledge/kb-mobile-toolbar.tsx`](../src/components/knowledge/kb-mobile-toolbar.tsx)):
  плавающий BN-`FormattingToolbar` на iOS не помещается, ловит клавиатуру, и
  Radix-`BlockTypeSelect` внутри не открывается по тапу. Решение — свой бар:
  работает через editor-API (`useActiveStyles`, `toggleStyles`, `addStyles`,
  `getTextCursorPosition().block` + `updateBlock`, `createLink`, `insertBlocks`/
  `removeBlocks`). Выбор типа блока / цвет / AI / действия — свои **полноэкранные
  листы** (`.kb-mobile-fullsheet`, паттерн Notion), НЕ Radix Select/Popover.
  Состав бара: тип блока · B/I/U/S/код · цвет текста+фона · ссылка ·
  комментарий (при `commentsBundle.canComment`) · AI (при `aiSlashEnabled`) ·
  ⋯ (вставить ниже / дублировать / удалить). Кнопки `onMouseDown preventDefault`
  (сохранить выделение); **не** `pointerdown` (на iOS отменил бы click).
  В [`blocknote-editor.tsx`](../src/components/knowledge/blocknote-editor.tsx):
  на touch `formattingToolbar={false}` + рендер `KbMobileToolbar`; на desktop —
  плавающий тулбар как был.
- **Позиционирование бара: плавающий НАД выделением, не над клавиатурой.**
  Сначала пробовали фикс. бар над клавиатурой — на iOS `position: fixed` ломается
  при открытой soft-клавиатуре (уезжает при скролле), а пересчёт `top` на каждый
  scroll давал дёрганье + бесконечный скролл (бар у низа вьюпорта раздувал
  прокручиваемую область). Итог: бар `position: absolute`, `top` в координатах
  документа = `scrollY + selRect.top − высота бара − зазор`
  (`window.getSelection().getRangeAt(0).getBoundingClientRect()`, фолбэк
  `getClientRects()` для схлопнутой каретки). Бар привязан к позиции выделения →
  скроллится вместе с текстом сам, без scroll-листенера. Пересчёт только на смену
  выделения / фокус / `visualViewport` resize.
- **AI-команды — единый источник** в
  [`src/lib/knowledge/ai-command-specs.ts`](../src/lib/knowledge/ai-command-specs.ts)
  (`KB_AI_COMMAND_SPECS` + `resolveAiSourceText` + `applyAiResultToEditor`):
  один список команд для десктопной `KbAiFormattingButton` и мобильного бара.
  Серверный вызов модели — `runKbAiCommand` в `ai-commands.ts`.
- **Комментарии (composer + тред) — полноэкранный лист на touch.** Плавающие
  BN-поповеры (`KbFloatingComposer` / `KbFloatingThread`) на мобильном прятались
  за тулбаром, тесно показывали @-упоминания и пересекались с системными меню
  iOS. На touch оба рендерятся через
  [`KbMobileCommentSheet`](../src/components/knowledge/blocks/kb-mobile-comment-sheet.tsx)
  — портал в body, панель размером с `visualViewport` (top/height обновляются на
  resize/scroll), нижний инпут держится над клавиатурой. `className="bn-thread"`
  на панели сохранён (composer-guard в `blocknote-editor.tsx` мониторит этот
  селектор). Закрытие: composer — blur + `stopPendingComment`; тред —
  `selectThread(undefined)`. Индикатор-облачко (`kb-thread-gutter.tsx`) тоже на
  touch прижат к правому краю и `position:absolute` (не уезжает/не плавает).
  Desktop — плавающие поповеры как были.

---

## 14. Коллекция БЗ (collection-блок) на мобильном

Файлы: [`kb-collection-block.tsx`](../src/components/knowledge/blocks/kb-collection-block.tsx),
[`collection/`](../src/components/knowledge/blocks/collection/).

- **`React stopPropagation` НЕ останавливает нативные listener'ы ProseMirror.**
  Collection-блок — это custom BlockNote-блок внутри `contenteditable`-редактора.
  ProseMirror вешает **нативный** `mousedown`-listener на корень редактора;
  React-`stopPropagation` (события навешаны делегацией на корень React) его не
  гасит. Поэтому тап по chrome блока (тулбар, вкладки видов, шапки колонок) всё
  равно фокусировал редактор под islandом → на iOS **вылезала клавиатура**, а
  тап уходил в выделение текста вместо открытия меню. `contentEditable={false}`
  на блоке не помогает — фокус уходит на редактор-предок. **Фикс:**
  `onMouseDownCapture` на корне блока с `event.preventDefault()` (capture-фаза,
  ДО дочерних хендлеров → ProseMirror видит `defaultPrevented`). Исключаем
  `input, textarea, select, [contenteditable='true'], [role='cell']` — полям и
  ячейкам фокус/редактирование нужны.
- **`autoFocus` в поповер-инпутах = клавиатура на мобильном.** Поля
  переименования колонки/вида (`column-menu.tsx`, `view-menu.tsx`) автофокусились
  при открытии меню → iOS поднимал клавиатуру. Поповеры рендерятся Radix-порталом
  в body (вне блока), так что capture-preventDefault их не ловит. **Фикс:**
  `autoFocus={!useIsMobile()}` — фокус только на desktop.
- **`user-select: none` на chrome `contentEditable={false}`-блока.** Текст
  заголовка/вкладок/тулбара/шапок колонок — selectable по умолчанию (false
  запрещает только редактирование, не выделение). iOS выделял пол-страницы по
  тапу. Глушим `user-select` на chrome, оставляем `text` на `input/textarea`.
- **Ячейки таблицы: `overflow: hidden`.** На узких колонках (мобильный) теги
  мультиселекта/длинный текст шире трека грид-колонки и без клипа **наезжали на
  соседний столбец**. Грид сам контент не обрезает — добавили `overflow: hidden`
  на `.kb-collection-table-cell`.

---

## 15. Зона нажатия 44×44: класс `touch-target`

**Симптом.** На телефоне трудно попасть в мелкие кнопки: дни недели в
редакторе шаблона (28×32), значок отметки на смене (24), крестик панели (32),
удаление получателя в форме выплаты (~15×32), стрелки года (27–32), ряд
инструментов таблиц (32). DS требует не меньше 44×44.

**Решение — не увеличивать кнопку, а расширить зону.** Класс `touch-target`
в [`globals.css`](../src/app/globals.css): на `(pointer: coarse)` у элемента
появляется невидимый `::before` 44×44 по центру (`max(100%, 44px)`), вид и
раскладка не меняются, на десктопе класс ничего не делает. Почему так:
увеличенные кнопки не влезали в ряд инструментов и в строку дней недели.

Правила (соседние цели, `overflow: hidden` у предка, две кнопки вплотную в
`TableSplitButton`, позиционирование, где уже стоит) — в
[`design-system.md`](design-system.md), «Зона нажатия: класс `touch-target`».
Здесь только то, что нужно для проверки:

- **Проверка в браузере:** `getComputedStyle(el, '::before').width` = 44px
  при эмуляции телефона и `document.elementFromPoint` за краем кнопки
  возвращает саму кнопку.

Мелкие цели, которые нельзя сделать одной кнопкой (31 день на графике
начислений), объединяем в одну область: см. DS «График по дням».

## 16. «Расписание» → «По шаблонам» на телефоне

Таблица шаблонов (`min-w-[900px]`) на 390px требовала горизонтального
скролла, а закреплённая колонка шаблонов съедала треть экрана. До `md` вид
идёт списком по дням, как «По сотрудникам»: в дне строки «шаблон → смена или
свободный слот», ниже «Другие смены» и «Другие задачи». У свободного слота
«+» на телефоне виден всегда — наведения нет. Таблица осталась с `md`
([`template-week.tsx`](../src/app/(dashboard)/schedule/_components/template-week.tsx)).

## 17. Аудит 20.12.2026: что исправлено и правила

Пройден обход на 375px и статическая проверка кода. Исправлено (PR «Мобильная
версия: исправления P1»):

- **Невидимые кнопки ловят нажатие.** `opacity-0` не отключает элемент:
  в строке уведомления прозрачные «Прочитано» и «В архив» лежали поверх даты,
  и тап по времени молча отправлял уведомление в архив. Правило: кнопки,
  проявляющиеся по `group-hover`, на сенсорном экране либо видны
  (`[@media(pointer:coarse)]:opacity-100`), либо стоят в другом месте, либо
  убраны из раскладки (`hidden`), — но не лежат прозрачными поверх другого.
  В уведомлениях: с мышью — поверх даты по наведению, на тач — под датой
  всегда ([`notification-row.tsx`](../src/components/shared/notification-row.tsx)).
  В комментариях базы знаний действия видны на тач всегда.
- **16px — у всех полей, включая свои.** Помимо `Input`/`Textarea`, это
  поле поиска `CommandInput` ([`command.tsx`](../src/components/ui/command.tsx),
  все выпадающие списки с поиском), онбординг, принятие приглашения, свойства
  страниц базы. Класс `text-sm` у `Input` в `className` перебивает базовый
  `text-base` (tailwind-merge) — писать `text-base md:text-sm`. Найти
  нарушителей: поиск `<Input`/`<input`/`<textarea` с `text-sm`/`text-xs`/`text-[13px]`
  в `className` без `text-base`.
- **Окно не выше экрана.** `DialogContent` — `max-h-[calc(100dvh-2rem)]
  overflow-y-auto`: высокое окно или окно с полем при открытой клавиатуре
  прокручивается, до кнопок можно добраться.
- **Мелкое разрушительное действие — с подтверждением.** «Удалить фото» в
  профиле — текст 12px вплотную к «Изменить фото»; теперь через `useConfirm`.

Второй заход (P2/P3 того же аудита):

- **Путь в шапке (с 20.12.2026).** Текущая страница на телефоне не пишется — она стоит заголовком ниже.
- **Путь в шапке, раньше.** На телефоне в путь из трёх звеньев раздел без ссылки не
  пишется — промежуточная ссылка сжималась до нуля, и оставалось «Люди / / Иван…»
  ([`breadcrumbs.tsx`](../src/components/shared/breadcrumbs.tsx)).
- **Ряд вкладок** затухает у края, за которым есть вкладки, и сам прокручивает
  выбранную в видимую часть ([`tabs.tsx`](../src/components/ui/tabs.tsx),
  CSS — globals.css «Ряд вкладок»). Своих `scrollIntoView` на экранах не нужно.
  Ширина ряда меняется и без смены его размера — подписи с числами приходят
  позже, догружается шрифт, — поэтому `TabsList` следит за размером каждой
  вкладки и за текстом в ряду; выбранная прокручивается при смене выбора и
  в момент, когда ряд перестал помещаться, а не на любую смену `data-state`
  (её меняют и подсказки на тех же кнопках).
- **Заголовок страницы** переносится, а не режется многоточием
  (`TablePageHeader`).
- **Строка периода.** «Сегодня» уезжало одно на следующую строку: на телефоне
  у недели графика нет года, у дня «Резервов» — короткий день недели («Сб, 19 декабря»).
- **Карточки списка.** Прочерк с `data-empty` (`EMPTY` гостей) в карточке на
  телефоне скрывается вместе со строкой, как пустая ячейка. Новый «прочерк» в
  ячейке списка — с `data-empty`, тогда правило работает само.
- **«Резервы» на телефоне — только просмотр** (действия с `md`), поэтому нижняя
  строка карточки без сведений там скрыта: была пустой полосой с чертой.
- **Подсказка «i»** («Обзор команды») открывается и нажатием. Общие подсказки
  `data-tip` на касание — см. §18.
- **`theme-color`** по теме (viewport в `app/layout.tsx` + `ThemeColorMeta` в
  `providers.tsx` для темы, выбранной вручную). Вырез и полоса «домой» — §18.
- **Онбординг и приглашение** — на токенах темы вместо `bg-white`/`text-gray-*`,
  высота `min-h-dvh`.
- `touch-target` добавлен: сброс фильтров и дат, «Снять выбор», флажок карточки
  списка, кружки цвета смены, «Закрыть подсказку» станции, «Отправить» в
  комментариях базы, стрелка «Назад» в пути.
- Меню сайдбара переключается в выезжающую панель с 768px, вёрстка страниц — с
  640px. На 640–767px это планшетная раскладка с меню-панелью; ошибки нет.

## 18. Подсказки на касание и вырез экрана

### Подсказки `data-tip` на касание
`GlobalTooltip` ([`global-tooltip.tsx`](../src/components/ui/global-tooltip.tsx))
раньше гасил подсказку самим касанием (`pointerdown`), и на телефоне и планшете
станции её не было видно. Теперь по `pointerType` касания:
- **текст или значок** (не кнопка и не ссылка) — подсказка по короткому
  касанию, повторное касание того же места прячет;
- **кнопка, ссылка, вкладка, поле или место с `cursor: pointer`** (нажимаемая
  карточка списка — курсор наследуется) — касание остаётся действием, подсказка по
  долгому нажатию (500 мс); `click` после него гасится, действие не срабатывает;
- подсказка встаёт **над** элементом (под ним палец), прячется через 4 с, по
  касанию в другом месте или прокрутке; сдвиг пальца больше 10 px — прокрутка,
  а не долгое нажатие;
- тап ловится по `pointerup`, а не по `click`: iOS не шлёт `click` по тапу на
  обычный текст без `cursor: pointer` (§13);
- фокус сразу после касания (Android фокусирует кнопку) подсказку не открывает.
Мышь и клавиатура — как раньше. Важное для телефона по-прежнему лучше не
прятать только в подсказку: у кнопки до неё надо догадаться долго нажать.

### Вырез и полоса «домой» (`viewport-fit=cover`)
`viewport.viewportFit = "cover"` в [`app/layout.tsx`](../src/app/layout.tsx):
страница рисуется до краёв экрана, отступы от выреза и полосы «домой» — через
`env(safe-area-inset-*)` (без выреза и на компьютере они 0):
- **страница** — `padding` у `body` слева, справа и снизу (globals.css);
- **панели у края** (`Sheet`, `EditDrawer`, полноэкранные уведомления на
  телефоне, дерево базы знаний) — классы `safe-edge-t/b/l/r`: прозрачная рамка
  шириной `env()`, а не `padding`, потому что экраны задают панелям свой
  padding (`p-0`), и tailwind-merge выбросил бы отступ. Цвет рамки —
  `transparent !important`; свою рамку с той же стороны на такой панели не
  ставить;
- **боковое меню на компьютере** сдвинуто на `env(safe-area-inset-left)` (как
  и страница) и отступает снизу (`safe-edge-b`) — подвал «Завершить работу»
  станции на iPad не под полосой «домой»;
- **плавающие полосы** (`SaveBar`, панель выделения, уведомления станции) —
  `bottom: calc(1rem + env(safe-area-inset-bottom))`;
- **окно** (`Dialog`) — высота за вычетом верхнего и нижнего отступа.
Строка состояния iOS в установленном приложении — `statusBarStyle: "default"`:
содержимое под неё не заходит, верхний отступ у шапки не нужен. При переходе на
`black-translucent` шапке понадобится `padding-top: env(safe-area-inset-top)`,
и белый текст строки состояния будет нечитаем в светлой теме.
Полноэкранные листы базы знаний (`.kb-mobile-fullsheet`) свои отступы задают
сами. Новая панель, прижатая к краю экрана, — с `safe-edge-*`; новая плавающая
полоса у низа — с `env(safe-area-inset-bottom)` в `bottom`. На устройстве с
вырезом не проверялось: в браузере `env()` не эмулируется.

## 19. Списки: строка в две линии

С 22.12.2026 таблица-список на телефоне — строки в две линии (`mobile.row` у
`DataTable`), а не карточки «подпись — значение». Правила — в
[`design-system.md`](design-system.md), «Страница-список и таблица». Экраны
настроек — «Список настроек» там же.

---

## Карта файлов

| Область | Файл |
|---|---|
| Глобальный overflow / шрифты | [`src/app/globals.css`](../src/app/globals.css) |
| Дашборд-shell (min-w-0, clip) | [`src/app/(dashboard)/layout.tsx`](../src/app/(dashboard)/layout.tsx) |
| Сайдбар (Sheet, collapsed, авто-закрытие) | [`src/components/shared/sidebar.tsx`](../src/components/shared/sidebar.tsx) |
| Тулбар таблиц | [`src/components/shared/table/table-controls.tsx`](../src/components/shared/table/table-controls.tsx) |
| Зона нажатия `touch-target` | [`src/app/globals.css`](../src/app/globals.css) |
| Ряд вкладок (затухание, прокрутка к выбранной) | [`src/components/ui/tabs.tsx`](../src/components/ui/tabs.tsx) |
| Путь в шапке на телефоне | [`src/components/shared/breadcrumbs.tsx`](../src/components/shared/breadcrumbs.tsx) |
| Карточки списка, скрытие прочерков `data-empty` | [`src/components/shared/table/data-table.module.css`](../src/components/shared/table/data-table.module.css) |
| Подсказки `data-tip` (касание) | [`src/components/ui/global-tooltip.tsx`](../src/components/ui/global-tooltip.tsx) |
| Вырез и полоса «домой» (`safe-edge-*`, body) | [`src/app/globals.css`](../src/app/globals.css) |
| Цвет строки состояния (`theme-color`) | [`src/app/layout.tsx`](../src/app/layout.tsx), [`src/components/shared/providers.tsx`](../src/components/shared/providers.tsx) |
| Расписание «По шаблонам» (список на телефоне) | [`src/app/(dashboard)/schedule/_components/template-week.tsx`](../src/app/(dashboard)/schedule/_components/template-week.tsx) |
| Менеджер столбцов | [`src/components/shared/table/table-column-manager.tsx`](../src/components/shared/table/table-column-manager.tsx) |
| Bulk-бар | [`src/components/shared/table/table-bulk-bar.tsx`](../src/components/shared/table/table-bulk-bar.tsx) |
| Уведомления | [`src/components/shared/notification-bell.tsx`](../src/components/shared/notification-bell.tsx) |
| Таблица итогов | [`src/app/(dashboard)/documents/inventory/[id]/results/_components/results-table.tsx`](../src/app/(dashboard)/documents/inventory/%5Bid%5D/results/_components/results-table.tsx) |
| Форма заполнения | [`src/app/(dashboard)/documents/inventory/[id]/_components/document-editor.tsx`](../src/app/(dashboard)/documents/inventory/%5Bid%5D/_components/document-editor.tsx) |
| Формат количества | [`src/lib/format/amount.ts`](../src/lib/format/amount.ts) |

---

## Полоса вкладок: вертикальная прокрутка из ничего

Общая полоса вкладок раздела ([`workspace-tabs.module.css`](../src/components/shared/workspace-tabs.module.css)) — `overflow-x: auto`. Если у `overflow-x` значение не `visible`, ось Y тоже перестаёт быть `visible` (становится `auto`), и любое выпирание на 1px даёт вертикальную полосу. Здесь его давала рамка `border-b` у списка плюс `-mb-px` у вкладки. Правило: нижняя линия ряда — внутренняя тень (`box-shadow: inset`), вкладки с `margin-bottom: 0`, у контейнера явно `overflow-y: hidden`, полосы прокрутки скрыты. То же сделано в `ProfileTabsList`. Новый ряд вкладок с `overflow-x-auto` собирать так же.
