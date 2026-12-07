import type { Metadata } from "next";
import { redirect } from "next/navigation";
import {
  getCachedUser,
  getCachedPermissionChecker,
} from "@/lib/supabase/server";
import { guestPhoneMatchCount, guestWinBackCount, loadGuests } from "./actions";
import { unwrapAction } from "@/lib/actions/result";
import { GuestsClient } from "./guests-client";
import { CrmNoAccess } from "../_components/crm-no-access";

export const metadata: Metadata = { title: "Гости" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function GuestsPage({
  searchParams,
}: {
  searchParams: Promise<{ guest?: string }>;
}) {
  // Старые ссылки на гостя (`?guest=<id>`: журнал, закладки) — на страницу гостя.
  const linkedId = (await searchParams).guest;
  if (linkedId && UUID.test(linkedId)) redirect(`/crm/guests/${linkedId.toLowerCase()}`);
  if (!(await getCachedUser())) redirect("/login");
  const can = await getCachedPermissionChecker();
  if (!can("crm.view_guests")) return <CrmNoAccess title="Нет доступа к гостям" can={can} />;
  // Список и число пар в «Совпадениях телефона» — параллельно. Владельца (только ему кнопка)
  // заранее не знаем: подсчёт проверяет его сам и не владельцу отвечает 0 без подсчёта пар.
  // Не получилось узнать — кнопки просто нет. Так же — число «Остывают» для кнопки «Кого
  // вернуть» (только с правом на подробности гостей; без него подсчёт отвечает 0).
  const [list, matches, coolingCount] = await Promise.all([
    loadGuests({
      search: "",
      group: "",
      birthday: "",
      archived: false,
      page: 0,
      size: 25,
      sort: "name",
      desc: false,
    }),
    guestPhoneMatchCount(),
    guestWinBackCount(),
  ]);
  const data = unwrapAction(list);
  const phoneMatches = data.canConfigure && matches.ok ? matches.data : 0;
  const cooling = data.canDetails && coolingCount.ok ? coolingCount.data : 0;
  return <GuestsClient key={data.venueId} initial={data} phoneMatches={phoneMatches} cooling={cooling} />;
}
