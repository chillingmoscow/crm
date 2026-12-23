"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertCircle } from "lucide-react";

import { PageFrame } from "@/components/shared/page-frame";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { isDeploymentSkewError } from "@/lib/deployment-skew";
import { maybeReloadForDeploymentSkew } from "@/lib/deployment-skew-reload";
import { useErrorRetry } from "@/hooks/use-error-retry";

/** Ошибка «Совпадений телефона»: в рамке раздела, без технических слов, с повтором. */
export default function GuestPhoneMatchesError({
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
    <PageFrame>
      <EmptyState
        icon={AlertCircle}
        title="Не удалось открыть совпадения телефона"
        description="Проверьте соединение и повторите попытку"
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button variant="outline" asChild>
              <Link href="/crm/guests">К списку гостей</Link>
            </Button>
            <Button onClick={retry}>Повторить</Button>
          </div>
        }
      />
    </PageFrame>
  );
}
