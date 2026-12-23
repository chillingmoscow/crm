import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

// Отдельного экрана автоматизаций нет: они (стаж, премии, штрафы,
// уведомления) настраиваются в «Условиях оплаты» заведения — туда и ведёт
// старый адрес. Без активного заведения — в «Зарплату». `loading.tsx` здесь не
// заводить: со скелетоном перенаправление уходит после начала ответа, его
// доделывает браузер, и роутер Next 15 падает с React #310.
export default async function AutomationsRedirectPage() {
  const supabase = await createClient();
  const { data: venueId } = await supabase.rpc("get_active_venue_id");
  redirect(venueId ? `/org/venues/${venueId}/payroll` : "/people/payroll");
}
