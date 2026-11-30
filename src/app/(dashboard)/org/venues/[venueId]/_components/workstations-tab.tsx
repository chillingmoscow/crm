"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { ProfileSection } from "@/components/shared/profile-section";
import { unwrapAction } from "@/lib/actions/result";
import { formatDayMonthTime } from "@/lib/format/date";
import { listWorkstations, revokeWorkstation } from "../workstation-actions";
import type { WorkstationRow } from "../workstation-read";

const STATUS: Record<WorkstationRow["status"], { label: string; tone: StatusTone }> = {
  pending: { label: "Ждёт подключения", tone: "warning" },
  active: { label: "Работает", tone: "success" },
  revoked: { label: "Отозвана", tone: "neutral" },
  blocked: { label: "Заблокирована", tone: "danger" },
};

function blockReason(reason: string | null): string {
  if (reason === "key_reuse") return "ключ использован на двух компьютерах";
  if (reason === "foreign_browser") return "вход станции перенесён в другой браузер";
  return "заблокирована";
}

/** Станция, которая после подтверждения ни разу не выходила на связь. */
function neverReported(s: WorkstationRow): boolean {
  return !s.lastSeenAt;
}

export function WorkstationsTab({
  venueId,
  timezone,
  initialStations,
}: {
  venueId: string;
  timezone: string;
  /** null — список не загрузился. */
  initialStations: WorkstationRow[] | null;
}) {
  // Список перечитываем серверным действием: адрес карточки пишется вкладкой,
  // и обновление дерева после действия может потеряться.
  const [stations, setStations] = useState<WorkstationRow[] | null>(initialStations);
  const [reloading, startReload] = useTransition();
  const [reloadError, setReloadError] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<WorkstationRow | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [revoking, startRevoke] = useTransition();

  const when = (value: string | null) => (value ? formatDayMonthTime(value, new Date(), timezone) : null);
  const activeCount = (stations ?? []).filter((s) => s.status === "active").length;

  const reload = () => {
    setReloadError(null);
    startReload(async () => {
      const res = await listWorkstations(venueId);
      if (res.ok) setStations(res.data);
      else setReloadError(res.error);
    });
  };

  const revoke = () => {
    if (!revokeTarget) return;
    setRevokeError(null);
    startRevoke(async () => {
      try {
        setStations(unwrapAction(await revokeWorkstation(venueId, revokeTarget.id)));
        toast.success(`Станция «${revokeTarget.name}» отозвана`);
        setRevokeTarget(null);
      } catch (e) {
        setRevokeError(e instanceof Error ? e.message : "Не удалось отозвать станцию");
      }
    });
  };

  return (
    <div className="flex flex-col gap-5">
      <ProfileSection title="Рабочие станции" description={`Активных станций: ${activeCount}`}>
        {stations === null ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-[13px] text-destructive">{reloadError ?? "Не удалось загрузить станции"}</p>
            <Button variant="outline" size="sm" disabled={reloading} onClick={reload}>
              {reloading ? "Загружаем…" : "Повторить"}
            </Button>
          </div>
        ) : stations.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">
            Станций пока нет
          </p>
        ) : (
          <ul className="flex flex-col divide-y">
            {stations.map((s) => {
              const status = STATUS[s.status] ?? STATUS.blocked;
              const approved = [s.approvedBy ? `Подтвердил ${s.approvedBy}` : null, when(s.approvedAt)]
                .filter(Boolean)
                .join(", ");
              const silent = s.status === "active" && neverReported(s);
              return (
                <li key={s.id} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium">{s.name}</span>
                      <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
                    </div>
                    {s.status === "blocked" && (
                      <p className="text-[13px] text-destructive">Причина: {blockReason(s.closeReason)}</p>
                    )}
                    <p className="text-[13px] text-muted-foreground">
                      {[
                        approved || null,
                        silent
                          ? "Ещё не выходила на связь"
                          : s.lastSeenAt
                            ? `Последний раз ${when(s.lastSeenAt)}`
                            : null,
                        s.lastIp ? `Адрес ${s.lastIp}` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    {s.status === "active" && s.activeUser && (
                      <p className="text-[13px] text-muted-foreground">Сейчас работает: {s.activeUser}</p>
                    )}
                  </div>
                  {s.status !== "revoked" && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setRevokeError(null);
                        setRevokeTarget(s);
                      }}
                    >
                      Отозвать
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </ProfileSection>

      <ConfirmDialog
        open={revokeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
        tone="destructive"
        title={`Отозвать станцию «${revokeTarget?.name ?? ""}»?`}
        description="Все входы на ней закроются сразу. Чтобы вернуть, компьютер придётся зарегистрировать заново."
        confirmLabel="Отозвать станцию"
        pendingLabel="Отзываем…"
        busy={revoking}
        error={revokeError}
        onConfirm={revoke}
      />
    </div>
  );
}
