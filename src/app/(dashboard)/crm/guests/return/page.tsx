import { redirect } from "next/navigation";
import { guestTab } from "@/lib/guests/status";

/**
 * Прежний адрес «Кого вернуть» (миграция 500): с вкладками статусов (506) это вкладка
 * «Остывают» страницы «Гости». Старые ссылки и закладки ведут туда; ссылка со своей вкладкой
 * (`?tab=lost`) открывает её, незнакомая вкладка — «Остывают».
 */
export default async function GuestWinBackRedirect({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const { tab } = await searchParams;
  // guestTab отдаёт «Все» и на незнакомое значение: «Все» — только по явному `?tab=all`
  // (у «Все» в адресе вкладки нет).
  const known = typeof tab === "string" && guestTab(tab) === tab;
  if (known && tab === "all") redirect("/crm/guests");
  redirect(`/crm/guests?tab=${known ? tab : "cooling"}`);
}
