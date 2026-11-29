import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Lock } from "lucide-react";
import { PageFrame } from "@/components/shared/page-frame";
import { EmptyState } from "@/components/ui/empty-state";
import {
  getCachedUser,
  getCachedPermissionChecker,
} from "@/lib/supabase/server";
import { loadGuest, loadGuests } from "./actions";
import { unwrapAction } from "@/lib/actions/result";
import { GuestsClient, type LinkedGuest } from "./guests-client";

export const metadata: Metadata = { title: "Гости" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function GuestsPage({
  searchParams,
}: {
  searchParams: Promise<{ guest?: string }>;
}) {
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
  // Ссылка на гостя (`?guest=<id>`: «Зал», палитра ⌘K, журнал) — карточку читаем
  // здесь, а не из браузера: панель открывается сразу, адрес чистится без
  // серверного действия в полёте.
  const linkedId = (await searchParams).guest;
  let linked: LinkedGuest | undefined;
  if (linkedId) {
    const found = UUID.test(linkedId) ? await loadGuest(data.venueId, linkedId.toLowerCase()) : null;
    linked = found?.ok ? { guest: found.data } : { error: found ? found.error : "Гость не найден" };
  }
  return <GuestsClient key={data.venueId} initial={data} linked={linked} />;
}
