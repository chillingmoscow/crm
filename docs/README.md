# Документация Sheerly

Куда смотреть, в зависимости от задачи. Если документ расходится с кодом, прав код: исправь документ в том же PR.

## Для всех

| Документ | О чём |
|---|---|
| [handbook/](handbook/README.md) | Пользовательская справка по разделам приложения, в порядке меню. Обновляется в каждом PR с видимыми изменениями |

## Разработка: с чего начать

| Документ | О чём |
|---|---|
| [../CLAUDE.md](../CLAUDE.md) | Стек, команды, архитектура, конвенции миграций и грабли. Первая остановка для разработчика и AI-агента |
| [CONVENTIONS.md](CONVENTIONS.md) | Чек-листы для новых сущностей: тенантность, жизненный цикл удаления, внешние денежные действия |
| [CURRENT_TENANCY.md](CURRENT_TENANCY.md) | Модель Account → LegalEntity → Venue, права, кто что видит |
| [../BACKLOG.md](../BACKLOG.md) | Отложенные фичи и технические решения |

## Дизайн и интерфейс

| Документ | О чём |
|---|---|
| [design-system.md](design-system.md) | Источник истины по UI: токены, компоненты, паттерны страниц, тексты, модули |
| [motion.md](motion.md) | Все анимации: где, какая кривая и длительность |
| [mobile-web.md](mobile-web.md) | Мобильная вёрстка и пойманные баги iOS Safari |
| [design/people-overview-metrics.md](design/people-overview-metrics.md) | Как считаются метрики «Обзора» сотрудников и кандидатов |
| [design/mockups/](design/mockups/) | HTML-макеты, на которые ссылается дизайн-система |
| [../DESIGN.md](../DESIGN.md), [../PRODUCT.md](../PRODUCT.md) | Короткий контекст продукта и дизайна для AI-скиллов |

## Модули и интеграции

| Документ | О чём |
|---|---|
| [payroll.md](payroll.md) | Зарплата: источники факта, правила, автоматизации, выплаты, официальная часть, KPI, инварианты |
| [sales-shifts.md](sales-shifts.md) | Продажи → Смены, деньги рабочего дня и фоновый обработчик Quick Resto (полосы) |
| [bank-statements-integration.md](bank-statements-integration.md) | Банковские выписки Т‑Банка и Сбера: загрузка, сверка, ключи, сертификаты |
| [adesk-mirror.md](adesk-mirror.md) | Копия Adesk на время перехода: чтение, сверка остатков, включение |
| [quickresto-integration.md](quickresto-integration.md) | API Quick Resto: слои, карта вызовов, грабли |
| [candidates.md](candidates.md) | Кандидаты и приём на работу: правила внешних вызовов, порядок увольнения |
| [notifications-emitter-guide.md](notifications-emitter-guide.md) | Как добавить новое уведомление (in-app и web push) |
| [automation-migration.md](automation-migration.md) | Перенос автоматизаций с n8n/Glide: что уже в Sheerly, что осталось и условия выключения |
| [dev-impersonation.md](dev-impersonation.md) | Dev-инструмент «смотреть как другой пользователь» |
| Рабочая станция заведения | Правило прав и вход станции — абзац «Рабочая станция» в [../CLAUDE.md](../CLAUDE.md); дизайн — [superpowers/specs/2026-11-30-workstation-v2-design.md](superpowers/specs/2026-11-30-workstation-v2-design.md) (этап 0б ещё впереди); порядок выкатки — [superpowers/plans/2026-11-30-workstation-v2.md](superpowers/plans/2026-11-30-workstation-v2.md); главная станции (блоки, график/задачи/база знаний) — спека [superpowers/specs/2026-11-30-workstation-home-design.md](superpowers/specs/2026-11-30-workstation-home-design.md) и план [superpowers/plans/2026-11-30-workstation-home.md](superpowers/plans/2026-11-30-workstation-home.md); отметка прихода по ПИНу вместо Quick Resto и уникальный ПИН — спека [superpowers/specs/2026-11-30-station-checkin-design.md](superpowers/specs/2026-11-30-station-checkin-design.md) и план с порядком выкатки [superpowers/plans/2026-11-30-station-checkin.md](superpowers/plans/2026-11-30-station-checkin.md), устройство в зарплате — [payroll.md](payroll.md); справка — [handbook/org/workstations.md](handbook/org/workstations.md) |
| [superpowers/specs/](superpowers/specs/) | Спеки фич, у которых ещё есть невыполненные этапы. Выполненную спеку удаляем, правила переносим в живые документы |

## Эксплуатация прода

| Документ | О чём |
|---|---|
| [ops-backups.md](ops-backups.md) | Бэкапы базы и проверка восстановления |
| [supabase-upgrade-runbook.md](supabase-upgrade-runbook.md) | Обновление self-hosted Supabase и закреплённые версии |

## История

| Документ | О чём |
|---|---|
| [MERGE_PLAN.md](MERGE_PLAN.md) | Завершённый план слияния finance-tracker. Остаётся, потому что на его параграфы ссылаются миграции 032–045 |

Разовые отчёты, QA-логи и выполненные планы в репозитории не храним: они остаются в git-истории, а действующие правила из них переносятся в документы выше.
