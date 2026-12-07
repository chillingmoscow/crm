import { BookOpen, CalendarRange, Contact, House, LayoutGrid, ListTodo, UserRoundCheck, type LucideIcon } from "lucide-react";

/**
 * Меню станции: те же разделы, что в `station-paths.ts`, с иконками и правами.
 * Отдельный файл, чтобы чистый `station-paths.ts` (его читает edge middleware)
 * не тянул иконки.
 *
 * «График» и «Задачи» — одна страница с видом в адресе: без `view` она
 * открывает запомненный вид, а это могут быть и задачи.
 */
export type StationNavItem = { title: string; href: string; icon: LucideIcon; permission?: string };

export const STATION_NAV: { title: string; items: StationNavItem[] }[] = [
  {
    title: "Зал",
    items: [
      { title: "Главная", href: "/station", icon: House },
      { title: "Резервы", href: "/crm/hall", icon: LayoutGrid, permission: "crm.view_reservations" },
      { title: "Гости", href: "/crm/guests", icon: Contact, permission: "crm.view_guests" },
      { title: "Кого вернуть", href: "/crm/guests/return", icon: UserRoundCheck, permission: "crm.view_guest_details" },
    ],
  },
  {
    title: "Смена",
    items: [
      { title: "График", href: "/schedule?view=list", icon: CalendarRange },
      { title: "Задачи", href: "/schedule?view=tasks", icon: ListTodo, permission: "schedule.review" },
      { title: "База знаний", href: "/knowledge", icon: BookOpen, permission: "kb.view_pages" },
    ],
  },
];
