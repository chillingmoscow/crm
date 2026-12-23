"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Contact } from "lucide-react";

import { ProfilePageFrame } from "@/components/shared/page-frame";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { isDeploymentSkewError } from "@/lib/deployment-skew";
import { maybeReloadForDeploymentSkew } from "@/lib/deployment-skew-reload";
import { useErrorRetry } from "@/hooks/use-error-retry";

/** Ошибка загрузки страницы гостя: остаёмся в рамке карточки, есть повтор. */
export default function GuestCardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const retry = useErrorRetry(reset);
  useEffect(() => {
    if (isDeploymentSkewError(error)) maybeReloadForDeploymentSkew(error);
  }, [error]);

  return (
    <ProfilePageFrame>
      <EmptyState
        icon={Contact}
        title="Не удалось открыть гостя"
        description="Повторите попытку. Если ошибка не пропадает, вернитесь к списку и откройте гостя снова"
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button variant="outline" asChild>
              <Link href="/crm/guests">К списку гостей</Link>
            </Button>
            <Button onClick={retry}>Повторить</Button>
          </div>
        }
      />
    </ProfilePageFrame>
  );
}
