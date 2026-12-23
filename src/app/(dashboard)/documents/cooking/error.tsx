"use client";
import { AlertCircle } from "lucide-react";
import { PageFrame } from "@/components/shared/page-frame";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { useErrorRetry } from "@/hooks/use-error-retry";
export default function CookingError({ reset }: { reset: () => void }) {
  const retry = useErrorRetry(reset);
  return (
    <PageFrame>
      <EmptyState
        icon={AlertCircle}
        title="Не удалось загрузить приготовления"
        description="Проверьте соединение и попробуйте ещё раз."
        action={<Button onClick={retry}>Повторить</Button>}
      />
    </PageFrame>
  );
}
