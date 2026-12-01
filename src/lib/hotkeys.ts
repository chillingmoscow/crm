/**
 * Display-only реестр горячих клавиш для модалки-справки
 * (src/components/shared/hotkeys-dialog.tsx). Сами обработчики живут
 * по месту (sidebar, kb-search-dialog, documents-table и т.д.);
 * этот файл — только источник правды для того, ЧТО показать пользователю.
 *
 * Группы помечены `section`: «global» показывается всегда, остальные —
 * только в своём разделе (по pathname). Так пользователь видит глобальные
 * клавиши + клавиши текущего раздела, а не весь список разом.
 *
 * Токен `Mod` рендерится как ⌘ на macOS и Ctrl на остальных платформах
 * (маппинг в компоненте по детекту платформы).
 */

export type HotkeySection = "global" | "knowledge" | "inventory" | "hall";

export type HotkeyEntry = {
  /** Абстрактные токены: "Mod", "Shift", "Enter", "Esc", "?", "B"… */
  keys: string[];
  description: string;
  /** Разделы, где строку не показываем: там то же сочетание значит другое
   *  и описано в группе раздела (⌘K в базе знаний — её поиск). */
  hiddenIn?: HotkeySection[];
  /** Только на рабочей станции (`true`) или только вне её (`false`): на станции
   *  цифры — ввод ПИНа для отметки прихода, а не горячие клавиши разделов. */
  station?: boolean;
};

export type HotkeyGroup = {
  title: string;
  section: HotkeySection;
  entries: HotkeyEntry[];
};

export const HOTKEY_GROUPS: HotkeyGroup[] = [
  {
    title: "Глобально",
    section: "global",
    entries: [
      { keys: ["Shift", "?"], description: "Открыть справку по горячим клавишам" },
      {
        keys: ["Mod", "K"],
        description: "Поиск и команды: разделы, люди, акты, операции",
        hiddenIn: ["knowledge"],
      },
      { keys: ["Mod", "B"], description: "Свернуть / развернуть боковое меню" },
      { keys: ["0–9"], description: "Отметить приход: набрать свой ПИН", station: true },
    ],
  },
  {
    title: "Акты инвентаризации (список)",
    section: "inventory",
    entries: [
      { keys: ["J"], description: "Следующая строка" },
      { keys: ["K"], description: "Предыдущая строка" },
      { keys: ["Enter"], description: "Открыть выделенный акт" },
      { keys: ["/"], description: "Поиск" },
      { keys: ["F"], description: "Показать / скрыть фильтры" },
    ],
  },
  {
    title: "Резервы",
    section: "hall",
    entries: [
      { keys: ["N"], description: "Новый резерв" },
      { keys: ["←"], description: "Предыдущий день (в «Неделе / Месяце» — неделя или месяц)" },
      { keys: ["→"], description: "Следующий день (в «Неделе / Месяце» — неделя или месяц)" },
      { keys: ["T"], description: "Сегодня" },
      { keys: ["F"], description: "Подобрать стол" },
      { keys: ["1"], description: "Столы", station: false },
      { keys: ["2"], description: "Список", station: false },
      { keys: ["3"], description: "Таймлайн", station: false },
      { keys: ["4"], description: "Неделя / Месяц", station: false },
    ],
  },
  {
    title: "База знаний",
    section: "knowledge",
    entries: [
      { keys: ["Mod", "K"], description: "Открыть поиск по страницам" },
      { keys: ["Mod", "Shift", "L"], description: "Заблокировать / разблокировать страницу" },
      { keys: ["Mod", "Shift", "F"], description: "Добавить / убрать страницу из избранного" },
      { keys: ["Mod", "Shift", "D"], description: "Дублировать страницу" },
      { keys: ["Mod", "Shift", "P"], description: "Создать новую страницу" },
      { keys: ["Mod", "Shift", "H"], description: "Открыть историю версий" },
      { keys: ["Mod", "Z"], description: "Отменить удаление вида коллекции" },
      { keys: ["Mod", "Enter"], description: "Отправить комментарий / ответ в треде" },
      { keys: ["Esc"], description: "Закрыть композер или всплывающее окно" },
    ],
  },
  {
    title: "Редактор страницы",
    section: "knowledge",
    entries: [
      { keys: ["Mod", "B"], description: "Жирный текст" },
      { keys: ["Mod", "I"], description: "Курсив" },
      { keys: ["Mod", "U"], description: "Подчёркнутый" },
      { keys: ["/"], description: "Меню блоков (вставить блок)" },
      { keys: ["Enter"], description: "Новый блок" },
      { keys: ["Shift", "Enter"], description: "Перенос строки внутри блока" },
    ],
  },
];

/**
 * Группы для текущего пути: всегда «global» + те, чей раздел совпадает с
 * pathname. KB-клавиши — только в /knowledge, инвентарные — в
 * /documents/inventory. `station` — вход рабочей станции: цифры там набирают
 * ПИН, поэтому 1–3 «Резервов» не показываются, а показывается ввод ПИНа.
 */
export function hotkeyGroupsForPath(pathname: string | null | undefined, station = false): HotkeyGroup[] {
  const path = pathname ?? "";
  const inSection = (section: HotkeySection) => {
    if (section === "global") return true;
    if (section === "knowledge") return path.startsWith("/knowledge");
    if (section === "inventory") return path.startsWith("/documents/inventory");
    if (section === "hall") return path.startsWith("/crm/hall");
    return false;
  };
  return HOTKEY_GROUPS.filter((group) => inSection(group.section)).map((group) => ({
    ...group,
    entries: group.entries.filter(
      (entry) =>
        !entry.hiddenIn?.some((section) => section !== "global" && inSection(section)) &&
        (entry.station === undefined || entry.station === station),
    ),
  }));
}
