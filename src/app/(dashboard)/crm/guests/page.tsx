import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Lock } from "lucide-react";
import { PageFrame } from "@/components/shared/page-frame";
import { EmptyState } from "@/components/ui/empty-state";
import {
  getCachedUser,
  getCachedPermissionChecker,
} from "@/lib/supabase/server";
import { guestDuplicateCount, loadGuests } from "./actions";
import { unwrapAction } from "@/lib/actions/result";
import { GuestsClient } from "./guests-client";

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
  if (!(await getCachedPermissionChecker())("crm.view_guests"))
    return (
      <PageFrame>
        <EmptyState
          icon={Lock}
          title="Нет доступа к гостям"
          description="Попросите владельца аккаунта выдать доступ"
        />
      </PageFrame>
    );
  const data = unwrapAction(await loadGuests({
    search: "",
    group: "",
    birthday: "",
    archived: false,
    page: 0,
    size: 25,
    sort: "name",
    desc: false,
  }));
  // Сколько пар ждёт «Разбора дублей» — только владельцу (canConfigure = владелец аккаунта),
  // лёгким подсчётом без самих пар. Не получилось узнать — кнопки просто нет.
  const duplicates = data.canConfigure ? await guestDuplicateCount(data.venueId) : null;
  return <GuestsClient key={data.venueId} initial={data} duplicates={duplicates?.ok ? duplicates.data : 0} />;
}
