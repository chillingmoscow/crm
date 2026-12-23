"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Archive } from "lucide-react";

import { ArchiveConfirmDialog } from "@/components/shared/archive-confirm-dialog";
import { ProfileDangerAction } from "@/components/shared/profile-danger-zone";
import { archiveVenue, restoreVenue, type VenueArchiveImpact } from "../../actions";

const UNDO_WINDOW_MS = 15_000;

/**
 * «Опасная зона» живого заведения — только владельцу аккаунта. Удалить
 * навсегда отсюда нельзя: сначала архив, удаление — из архива заведений
 * (docs/CONVENTIONS.md §2).
 */
export function VenueDangerZone({
  venueId,
  venueName,
  impact,
}: {
  venueId: string;
  venueName: string;
  impact: VenueArchiveImpact;
}) {
  const router = useRouter();
  const [archiveOpen, setArchiveOpen] = useState(false);

  const handleArchive = async () => {
    const result = await archiveVenue(venueId, { confirmName: venueName });
    if (result.error) return { error: result.error };
    setArchiveOpen(false);
    toast(`Заведение «${venueName}» в архиве`, {
      duration: UNDO_WINDOW_MS,
      action: {
        label: "Отменить",
        onClick: async () => {
          const r = await restoreVenue(venueId);
          if (r.error) {
            toast.error(r.error);
            return;
          }
          toast.success(`Заведение «${venueName}» восстановлено`);
          router.push(`/org/venues/${venueId}`);
          router.refresh();
        },
      },
    });
    router.push("/org/venues");
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-3">
      <ProfileDangerAction
        icon={Archive}
        title="Архивировать заведение"
        description="Заведение пропадёт из списков и переключателя заведений. Документы, операции и склады сохранятся. Вернуть или удалить навсегда можно из архива заведений"
        actionLabel="Архивировать"
        onAction={() => setArchiveOpen(true)}
      />

      <ArchiveConfirmDialog
        open={archiveOpen}
        onOpenChange={setArchiveOpen}
        entityGenitive="заведение"
        entityName={venueName}
        impact={[
          { label: "Документы", count: impact.documents },
          { label: "Операции", count: impact.transactions },
          { label: "Назначения сотрудников", count: impact.staff },
          { label: "Подразделения", count: impact.departments },
          { label: "Должности", count: impact.roles },
          { label: "Приглашения", count: impact.invitations },
          { label: "Залы", count: impact.halls },
          { label: "Столы", count: impact.tables },
          { label: "Резервы", count: impact.reservations },
          { label: "Склады", count: impact.stores },
        ]}
        description="Это не удаление: заведение пропадёт из списков и переключателя, сотрудники не смогут в него переключиться, а документы, операции и склады сохранятся. Вернуть можно из архива заведений в любой момент"
        onConfirm={handleArchive}
      />
    </div>
  );
}
