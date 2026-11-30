"use client";

import { useCallback, useRef, useState } from "react";

/**
 * Состояние, которое обработчики клавиш читают без отставания: ref меняется
 * сразу, а не после перерисовки. Иначе две клавиши подряд в одном кадре
 * (быстрый набор, сканер, вставка) видели бы одно и то же прежнее значение,
 * и цифра терялась бы.
 */
export function useRefState<T>(initial: T): [T, { readonly current: T }, (next: T) => void] {
  const [value, setValue] = useState(initial);
  const ref = useRef(initial);
  const set = useCallback((next: T) => {
    ref.current = next;
    setValue(next);
  }, []);
  return [value, ref, set];
}
