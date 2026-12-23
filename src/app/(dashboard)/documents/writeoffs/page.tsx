import type { Metadata } from "next";
import { redirect } from "next/navigation";
import {
  createClient,
  getCachedActiveVenueId,
  getCachedUser,
  getCachedPermissionChecker,
} from "@/lib/supabase/server";
import { asLooseDb } from "@/lib/supabase/loose";
import { dateInZone } from "@/lib/schedule/utils";
import { readPendingActs } from "@/lib/stock/acts/pending";
import { unwrapAction } from "@/lib/actions/result";
import { loadWriteoffDeduction, loadWriteoffs } from "./actions";
import { loadStockActsMonth } from "./acts-actions";
import { StockActsPage } from "../_components/stock-acts-page";
import { WriteoffsClient } from "./writeoffs-client";

export const metadata: Metadata = { title: "Акты списаний" };

/** Сколько актов из Sheerly ждут проведения — для плашки; сбой — клиент дочитает сам. */
async function loadPendingActs(venueId: string | null) {
  if (!venueId) return null;
  return { venueId, ...(await readPendingActs(asLooseDb(await createClient()), venueId, "writeoff")) };
}

export default async function WriteoffsPage() {
  if (!(await getCachedUser())) redirect("/login");
  const can = await getCachedPermissionChecker();
  // Журнал Quick Resto — только с правом видеть итоги инвентаризации. Без него (сотрудник,
  // станция) — свои акты и форма, у ответственного ещё и очередь.
  if (!can("inventory.view_results")) return <StockActsPage kind="writeoff" />;
  // Строка удержания за текущий месяц — с сервера, одной волной со списком,
  // чтобы таблица не уезжала вниз, когда она догрузится. Месяц — по Москве:
  // если у заведения он другой, клиент сверит и запросит сам. Права
  // проверяет само действие; сбой — клиент тоже запросит сам.
  const month = `${dateInZone(new Date(), "Europe/Moscow").slice(0, 7)}-01`;
  const [initialResult, deduction, pending, acts] = await Promise.all([
    loadWriteoffs(),
    getCachedActiveVenueId().then((venueId) =>
      venueId
        ? loadWriteoffDeduction(venueId, month)
            .then(unwrapAction)
            .then((r) => ({ venueId, month, visible: r.visible, posted: r.posted }))
            .catch(() => undefined)
        : undefined,
    ),
    can("stock.post_acts") ? getCachedActiveVenueId().then(loadPendingActs).catch(() => null) : null,
    can("stock.post_acts") || can("stock.create_acts")
      ? getCachedActiveVenueId().then((venueId) =>
          venueId
            ? loadStockActsMonth(venueId, "writeoff", month.slice(0, 7)).then((result) => ({ venueId, month, result }))
            : null,
        )
      : null,
  ]);
  const initial = unwrapAction(initialResult);
  const initialDeduction =
    deduction && deduction.venueId === initial.venueId
      ? { month: deduction.month, visible: deduction.visible, posted: deduction.posted }
      : undefined;
  const initialPending =
    pending && pending.venueId === initial.venueId ? { count: pending.count, oldestAt: pending.oldestAt } : null;
  return (
    <WriteoffsClient
      key={initial.venueId}
      initial={initial}
      initialDeduction={initialDeduction}
      initialPending={initialPending}
      initialActs={acts && acts.venueId === initial.venueId ? { month: acts.month, result: acts.result } : null}
    />
  );
}
