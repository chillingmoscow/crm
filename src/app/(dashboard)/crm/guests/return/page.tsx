import { redirect } from "next/navigation";

/**
 * Прежний адрес «Кого вернуть» (миграция 500): с вкладками статусов (506) это вкладка
 * «Остывают» страницы «Гости». Старые ссылки и закладки ведут туда.
 */
export default function GuestWinBackRedirect() {
  redirect("/crm/guests?tab=cooling");
}
