---
name: Sheerly
description: Единая CRM для ежедневной работы заведений
colors:
  brand: "#1570EF"
  destructive: "#d92d20"
  background: "#fafafa"
  foreground: "#09090b"
  muted: "#f4f4f5"
  muted-foreground: "#71717a"
  border: "#e4e4e7"
typography:
  page-title:
    fontFamily: Inter
    fontSize: 36px
    fontWeight: 700
  entity-title:
    fontFamily: Inter
    fontSize: 28px
    fontWeight: 700
  section-title:
    fontFamily: Inter
    fontSize: 16px
    fontWeight: 600
  body:
    fontFamily: Inter
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.43
  label:
    fontFamily: Inter
    fontSize: 12px
    fontWeight: 500
rounded:
  control: 6px
  table: 8px
  popover: 10px
  dialog: 12px
  section: 14px
spacing:
  cell: 12px
  mobile-page: 16px
  page: 42px
---

## 1. Overview

Спокойный, аккуратный, функциональный интерфейс. Дизайн служит ежедневной работе с данными. Общие компоненты важнее визуально похожих копий.

Источник правды — [docs/design-system.md](docs/design-system.md): токены, шкалы, компоненты, паттерны страниц и правила модулей. Движение — [docs/motion.md](docs/motion.md), мобильная вёрстка — [docs/mobile-web.md](docs/mobile-web.md). Этот файл — краткая выжимка для быстрого контекста; при расхождении действует design-system.md. `sheerly.pen` — архив, не обновляется.

## 2. Colors

Нейтральная палитра Zinc и один акцент `brand` для всех главных действий, ссылок и активных состояний. Красный `destructive` — только удаление, необратимое и ошибки. Статусы — тоны `StatusBadge` (`bg-{c}-500/10` + `text-{c}-700 dark:text-{c}-400`, без рамки). Цвета в коде только через токены, hex не хардкодим. Светлая и тёмная темы меняют значения переменных, а не структуру компонентов.

## 3. Typography

Inter. Кегли только по шкале: 12, 13, 14, 16, 18 (заголовок окна), 20, 28, 36, 56; веса 400 / 500 / 600 / 700. Заголовок страницы-списка 36px/700 (28 на телефоне) без описания под ним, имя в карточке сущности 28px/700, заголовок секции 16px/600, текст 14px, подписи 12px/500 без uppercase. Числа в таблицах и показателях — `tabular-nums`.

## 4. Elevation

Таблицы и карточки отделены тонкой границей, без тяжёлой тени. Тени — стандартная шкала Tailwind: поповеры и меню `shadow-md`, боковая панель и подсказка `shadow-lg`, окно `shadow-xl`. Своих теней не заводим.

## 5. Components

Каркасы: `PageFrame` (поля страницы), `ProfilePageFrame` (карточка сущности, колонка 720px), `TablePageHeader` + `TableControls` + `TableConditions` + `DataTable` (любой список; на телефоне карточки), `EditDrawer` (правка, 520px), `ConfirmDialog` (подтверждения с тоном и списком последствий), `SaveBar` (сохранение формы на странице), `StatusBadge`, `Money`, `PersonAvatar`, `Breadcrumbs`, `MetricStrip`, `EmptyState`. Таблица: строка 60px, шапка 44px, отступ ячейки 12px, радиус карточки 8px. Кнопки: 40px в формах, 36px в шапках и рядах инструментов; одна brand-кнопка на экран.

## 6. Do's and Don'ts

Брать общий компонент, а не собирать похожий. Проверять результат в браузере на широком и узком экране, в светлой и тёмной теме. Не выдумывать токены, размеры, отступы и скругления; нового правила нет в design-system.md — сначала согласовать и записать. Не использовать нативные `<select>` и поля даты, `window.confirm`, нативный `title`, свои форматтеры денег и бейджи статусов.
