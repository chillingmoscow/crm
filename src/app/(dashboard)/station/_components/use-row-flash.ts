"use client";

import { useEffect, useRef, useState } from "react";

import { changedRowKeys, ROW_FLASH_MS, rowSignatures, type RowSignatures } from "@/lib/workstation/row-changes";

const NONE: ReadonlySet<string> = new Set();

/**
 * Ключи строк, которые появились или поменялись с прошлого показа блока, — на
 * `ROW_FLASH_MS`, потом пусто. Первый показ ничего не подсвечивает. `key` и
 * `signature` — функции уровня модуля (не пересоздаются на каждый рендер).
 */
export function useRowFlash<T>(
  rows: readonly T[] | null | undefined,
  key: (row: T) => string,
  signature: (row: T) => string,
): ReadonlySet<string> {
  const [flash, setFlash] = useState<ReadonlySet<string>>(NONE);
  const prev = useRef<RowSignatures | null>(null);
  const timer = useRef<number | null>(null);
  const fns = useRef({ key, signature });

  useEffect(() => {
    if (!rows) return;
    const next = rowSignatures(rows, fns.current.key, fns.current.signature);
    const changed = changedRowKeys(prev.current, next);
    prev.current = next;
    if (changed.size === 0) return;
    if (timer.current !== null) window.clearTimeout(timer.current);
    setFlash(changed);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setFlash(NONE);
    }, ROW_FLASH_MS);
  }, [rows]);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );
  return flash;
}
