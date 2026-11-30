import { Lock } from "lucide-react";
import { PageFrame } from "@/components/shared/page-frame";
import { EmptyState } from "@/components/ui/empty-state";

/**
 * Нет права на раздел CRM. У кого есть доступ к рабочей станции, тот работает с
 * бронями и гостями на компьютере заведения — ему не «просить доступ», а идти туда.
 * На самой станции `workstation.access` в наборе нет, там остаётся обычный текст.
 */
export function CrmNoAccess({ title, can }: { title: string; can: (code: string) => boolean }) {
  const stationOnly = can("workstation.access");
  return (
    <PageFrame>
      <EmptyState
        icon={Lock}
        title={stationOnly ? "Только с рабочей станции заведения" : title}
        description={
          stationOnly
            ? "Брони, «Зал» и гости открываются на компьютере заведения"
            : "Попросите владельца аккаунта выдать доступ"
        }
      />
    </PageFrame>
  );
}
