"use client";

import { useEffect } from "react";

/**
 * Системное меню браузера по правой кнопке — только там, где оно полезно:
 * на ссылках («открыть в новой вкладке»), в полях ввода и редакторе
 * (вставить, проверка орфографии), на выделенном тексте (копировать) и на
 * картинках. В остальных местах приложения правая кнопка ничего не открывает,
 * кроме наших собственных меню (они сами вызывают `preventDefault`, решение
 * Павла 30.11.2026). Монтируется один раз в dashboard-layout.
 */
export function NativeContextMenuGuard() {
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target instanceof Element ? e.target : null;
      if (!target) return;
      if (target.closest("a[href], input, textarea, select, img, video, [contenteditable=''], [contenteditable='true']")) return;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.toString().trim()) return;
      e.preventDefault();
    };
    document.addEventListener("contextmenu", onContextMenu);
    return () => document.removeEventListener("contextmenu", onContextMenu);
  }, []);
  return null;
}
