"use client";

import Link from "next/link";
import { BadgeCheck } from "lucide-react";

import { StatusBadge } from "@/components/ui/status-badge";
import { ProfileSection } from "@/components/shared/profile-section";
import { certificateKindLabel, certificateStatus } from "@/lib/finance/certificates";
import { formatDateCell } from "@/lib/format/date";
import type { IngredientCertificate } from "@/lib/inventory/ingredient-certificates";

const TONE = { expired: "danger", expiring: "warning", ok: "success", none: "neutral" } as const;

/**
 * Вкладка «Сертификаты»: на что выдан и сколько действует. Добавляют и правят
 * их в карточке контрагента — здесь только просмотр.
 */
export function NomenclatureCertificates({
  certificates,
  today,
  canOpenCounterparty,
}: {
  certificates: IngredientCertificate[];
  today: string;
  canOpenCounterparty: boolean;
}) {
  return (
    <ProfileSection
      title="Сертификаты и лицензии"
      description="Документы на эту позицию. Добавляются в карточке контрагента, в разделе «Документы»"
    >
      {certificates.length === 0 ? (
        <p className="text-sm text-muted-foreground">На эту позицию сертификатов пока нет</p>
      ) : (
        <ul className="space-y-2">
          {certificates.map((certificate) => {
            const status = certificateStatus(certificate.validUntil, today);
            const title = `${certificateKindLabel(certificate.kind)}${certificate.number ? ` № ${certificate.number}` : ""}`;
            const period = certificate.validUntil
              ? `${certificate.validFrom ? `с ${formatDateCell(certificate.validFrom)} ` : ""}до ${formatDateCell(certificate.validUntil)}`
              : "бессрочно";
            return (
              <li key={certificate.id} className="flex items-center gap-3 rounded-lg border px-3 py-2">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                  <BadgeCheck className="size-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium" data-tip={title}>
                    {title}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {canOpenCounterparty ? (
                      <Link
                        href={`/finance/counterparties/${certificate.counterpartyId}?tab=documents`}
                        className="hover:text-foreground hover:underline"
                      >
                        {certificate.counterpartyName}
                      </Link>
                    ) : (
                      certificate.counterpartyName
                    )}
                    {` · ${period}`}
                  </span>
                </div>
                <StatusBadge tone={TONE[status.tone]}>{status.label}</StatusBadge>
              </li>
            );
          })}
        </ul>
      )}
    </ProfileSection>
  );
}
