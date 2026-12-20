import type { Metadata } from "next";
import { redirect } from "next/navigation";
import {
  getCachedUser,
  getCachedPermissionChecker,
} from "@/lib/supabase/server";
import { guestPhoneMatchCount, loadGuestStatusCounts, loadGuests } from "./actions";
import { unwrapAction } from "@/lib/actions/result";
import { guestTab, guestTabQuery } from "@/lib/guests/status";
import { GuestsClient } from "./guests-client";
import { CrmNoAccess } from "../_components/crm-no-access";

export const metadata: Metadata = { title: "Гости" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function GuestsPage({
  searchParams,
}: {
  searchParams: Promise<{ guest?: string; tab?: string }>;
}) {
  const query = await searchParams;
  // Старые ссылки на гостя (`?guest=<id>`: журнал, закладки) — на страницу гостя.
  const linkedId = query.guest;
  if (linkedId && UUID.test(linkedId)) redirect(`/crm/guests/${linkedId.toLowerCase()}`);
  if (!(await getCachedUser())) redirect("/login");
  const can = await getCachedPermissionChecker();
  if (!can("crm.view_guests")) return <CrmNoAccess title="Нет доступа к гостям" can={can} />;
  // Вкладка — из адреса (`?tab=`; незнакомая — «Все»), дальше её держит экран.
  const tab = guestTab(query.tab);
  const { status, sort } = guestTabQuery(tab);
  // Список, числа вкладок и число пар в «Совпадениях телефона» — параллельно. Владельца
  // (только ему кнопка) заранее не знаем: подсчёт проверяет его сам и не владельцу отвечает
  // 0 без подсчёта пар. Не получилось узнать числа — кнопки или чисел на вкладках просто нет.
  const [list, matches, counts] = await Promise.all([
    loadGuests({
      search: "",
      group: "",
      birthday: "",
      archived: false,
      page: 0,
      size: 25,
      sort,
      desc: false,
      ...(status.length > 0 && { status }),
    }),
    guestPhoneMatchCount(),
    loadGuestStatusCounts(),
  ]);
  const data = unwrapAction(list);
  const phoneMatches = data.canConfigure && matches.ok ? matches.data : 0;
  return (
    <GuestsClient
      key={data.venueId}
      initial={data}
      initialTab={tab}
      initialCounts={counts.ok ? counts.data.counts : null}
      initialStatusRules={counts.ok ? counts.data.rules : null}
      phoneMatches={phoneMatches}
    />
  );
}
