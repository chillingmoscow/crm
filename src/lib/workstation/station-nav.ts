import { BookOpen, CalendarRange, Contact, CookingPot, House, LayoutGrid, ListTodo, PackageMinus, PackageOpen, Truck, type LucideIcon } from "lucide-react";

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
  {
    title: "Документы",
    items: [
      { title: "Акты списаний", href: "/documents/writeoffs", icon: PackageMinus, permission: "stock.create_acts" },
      { title: "Акты приготовлений", href: "/documents/cooking", icon: CookingPot, permission: "stock.create_cooking" },
      { title: "Акты переработки", href: "/documents/processing", icon: PackageOpen, permission: "stock.create_processing" },
      { title: "Приходные накладные", href: "/documents/supplies", icon: Truck, permission: "stock.create_supplies" },
    ],
  },
];
