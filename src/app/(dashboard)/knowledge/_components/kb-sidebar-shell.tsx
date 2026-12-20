"use client";

import { useEffect, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { useSidebar } from "@/components/ui/sidebar";
import { KbSidebarResizer } from "@/app/(dashboard)/knowledge/_components/kb-sidebar-resizer";
import {
  cancelPeekClose,
  initKbSidebarHidden,
  schedulePeekClose,
  setKbSidebarPeek,
  useKbSidebarVisibility,
} from "@/app/(dashboard)/knowledge/_components/kb-sidebar-visibility-store";

/**
 * Клиентская обёртка над KB-сайдбаром (resizer + tree).
 *
 * Три режима рендера:
 *   1. **visible** (`hidden=false`) — обычный inline-aside, sticky
 *      слева в гриде knowledge/layout. Это default.
 *   2. **hidden** (`hidden=true && !peeking`) — НИЧЕГО не рендерим
 *      (return null) — main-content в layout'е (`flex-1 min-w-0`)
 *      сам растянется на всю ширину.
 *   3. **peek** (`hidden=true && peeking=true`) — aside рендерится
 *      `position:fixed` overlay'ем над main-content'ом, со своим
 *      slide-in / box-shadow эффектом. На mouseleave запускаем
 *      300мс grace-таймер; если за это время mouseenter — таймер
 *      отменяется. Иначе → setKbSidebarPeek(false).
 *
 * Initial-state приходит с сервера (`initialHidden`, читается из cookie
 * в knowledge/layout.tsx) — записываем в store через
 * `initKbSidebarHidden()` на mount, чтобы избежать flicker'а при
 * гидратации.
 */
export function KbSidebarShell({
  initialHidden,
  sidebarInitialWidth,
  children,
}: {
  initialHidden: boolean;
  /** Прокидываем дальше в KbSidebarResizer (тоже cookie-backed,
   *  читается на сервере в том же knowledge/layout.tsx). */
  sidebarInitialWidth?: number;
  children: ReactNode;
}) {
  const visibility = useKbSidebarVisibility();
  // Берём текущее состояние main-сайдбара чтобы offset overlay'я был
  // корректным: collapsed = icon-width (~3rem), expanded = full-width.
  const { state: mainSidebarState, isMobile } = useSidebar();

  // SSR-mirror (Codex P2 на PR #129): пока не отрабатает hydration-effect,
  // module-store ещё не получил `initialHidden` из cookie — getSnapshot()
  // возвращает дефолт `{hidden:false}`. Если cookie на самом деле
  // `kb_sidebar_hidden=true`, SSR-HTML и первый CSR-рендер показали бы
  // visible-сайдбар, и только потом overlay/null прятал бы его — flicker.
  // Поэтому до hydration'а читаем `initialHidden` напрямую (он правильный,
  // т.к. сервер прочитал cookie в knowledge/layout); ПОСЛЕ — переходим на
  // store, где живут toggle и peek.
  const [hydrated, setHydrated] = useState(false);

  // Push initial state в store ОДИН раз. После этого sidebar.tsx (иконка)
  // и сам shell читают одинаковое значение через useKbSidebarVisibility.
  // Параллельно поднимаем `hydrated` чтобы рендер переключился со
  // SSR-mirror'а на store.
  useEffect(() => {
    initKbSidebarHidden(initialHidden);
    setHydrated(true);
  }, [initialHidden]);

  const hidden = hydrated ? visibility.hidden : initialHidden;
  const peeking = hydrated ? visibility.peeking : false;

  // Cleanup на unmount — ВАЖНО сбросить peek-state'а, не только таймер
  // (Codex P1 на PR #129). Module-store переживает route-changes, и если
  // юзер уходит с /knowledge во время открытого overlay'я (peeking=true)
  // и таймер ещё не выстрелил, при возврате на /knowledge KbSidebarShell
  // снова смонтируется со state'ом `hidden=true && peeking=true` → overlay
  // вылезет без какого-либо hover'а. Сначала отменяем pending-таймер,
  // потом явно тушим peek.
  useEffect(() => {
    return () => {
      cancelPeekClose();
      setKbSidebarPeek(false);
    };
  }, []);

  // Inline visible — sticky-колонка во всю высоту экрана. Не уезжает при
  // открытом меню: блокировка прокрутки больше не делает body
  // scroll-контейнером (globals.css, body[data-scroll-locked]).
  if (!hidden) {
    return (
      <aside
        aria-label="Дерево страниц"
        className="hidden md:flex sticky top-[var(--impersonation-offset,0px)]
                   h-[calc(100svh_-_var(--impersonation-offset,0px))] shrink-0
                   flex-col border-r bg-sidebar"
      >
        <KbSidebarResizer initialWidth={sidebarInitialWidth}>
          {children}
        </KbSidebarResizer>
      </aside>
    );
  }

  // Hidden && не peek → ничего. Main-content растягивается.
  if (!peeking) return null;

  // Peek-overlay: fixed, поверх main-content'а. left отступаем на
  // ширину main-сайдбара (collapsed = icon-width, expanded = full-width).
  // На мобильных main-сайдбар скрыт — left=0. Сайдбар сдвинут на отступ под
  // вырез (ui/sidebar.tsx) — дерево встаёт сразу за ним, на тот же отступ.
  const leftOffset = isMobile
    ? "0"
    : mainSidebarState === "collapsed"
      ? "calc(env(safe-area-inset-left) + var(--sidebar-width-icon))"
      : "calc(env(safe-area-inset-left) + var(--sidebar-width))";

  return (
    <aside
      aria-label="Дерево страниц (предпросмотр)"
      onMouseEnter={cancelPeekClose}
      onMouseLeave={schedulePeekClose}
      className={cn(
        "fixed bottom-0 top-[var(--impersonation-offset,0px)] z-40 shrink-0 flex flex-col",
        "border-r bg-sidebar shadow-lg",
        // Низ дерева — не под полосой «домой» на iPad (globals.css).
        "safe-edge-b",
        // Выезжает от основного меню вправо (docs/motion.md).
        "motion-slide-in-left",
      )}
      style={{ left: leftOffset }}
    >
      <KbSidebarResizer>{children}</KbSidebarResizer>
    </aside>
  );
}
