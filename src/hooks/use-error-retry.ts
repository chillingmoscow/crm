"use client";

import { startTransition, useCallback } from "react";
import { useRouter } from "next/navigation";

/**
 * «Повторить» на экране ошибки раздела. Один `reset()` только перерисовывает
 * то, что уже пришло, — вместе с той же ошибкой: данные раздела читает сервер,
 * поэтому сначала их запрашиваем заново.
 */
export function useErrorRetry(reset: () => void): () => void {
  const router = useRouter();
  return useCallback(() => {
    startTransition(() => {
      router.refresh();
      reset();
    });
  }, [router, reset]);
}
