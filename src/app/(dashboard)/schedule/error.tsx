"use client";
import { Button } from "@/components/ui/button";
import { useErrorRetry } from "@/hooks/use-error-retry";
export default function Error({ reset }: { reset: () => void }) {
  const retry = useErrorRetry(reset);
  return (
    <div className="p-8 space-y-4">
      <h2>Не удалось загрузить расписание</h2>
      <p className="text-muted-foreground">
        Проверьте подключение и повторите попытку.
      </p>
      <Button onClick={retry}>Повторить загрузку</Button>
    </div>
  );
}
