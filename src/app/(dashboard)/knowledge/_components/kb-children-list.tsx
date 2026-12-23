"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ArrowUpRight } from "lucide-react";

import { KbDocSection } from "@/app/(dashboard)/knowledge/_components/kb-doc-section";
import { KbPageIcon } from "@/components/knowledge/kb-page-icon";
import { useKbPageStateOverride } from "@/app/(dashboard)/knowledge/_components/kb-page-state-overrides-store";
import type { KbPageTreeRow } from "@/types/knowledge";

interface KbChildrenListProps {
  /** Текущая страница, чьих children показываем. */
  pageId: string;
  /** Уже загруженный snapshot всех живых страниц (тот же что в `[slug]/page.tsx`
   *  для `countDescendants`) — чтобы не делать второй запрос в БД. */
  allPages: KbPageTreeRow[];
  /** Server-side page setting. Override-store gives instant client toggle. */
  initialVisible: boolean;
}

/**
 * Notion-style auto-listing подстраниц на странице-родителе. Парная к
 * `<KbBacklinks>` секция: backlinks показывают входящие ссылки, а эта —
 * children по `parent_id`. Без неё `parent_id` живёт только в sidebar-
 * дереве и юзер не видит связи между страницами на самой странице.
 *
 * Render-time компонент: данные приходят из `allPages` snapshot'а,
 * который уже загружен в [slug]/page.tsx — нет лишнего round-trip'а в БД.
 * При перемещении страницы в дереве (`moveKbPageInTree`) и последующем
 * `router.refresh()` список здесь обновится автоматически.
 *
 * Если у страницы 0 children — секция не рендерится (без шума на
 * листовых страницах).
 */
export function KbChildrenList({
  pageId,
  allPages,
  initialVisible,
}: KbChildrenListProps) {
  const [shown, setShown] = useState({ pageId, limit: 50 });
  const limit = shown.pageId === pageId ? shown.limit : 50;
  const stateOverride = useKbPageStateOverride(pageId);
  const visible = stateOverride?.showChildren ?? initialVisible;
  const children = allPages
    .filter((p) => p.parent_id === pageId)
    .sort(
      (a, b) =>
        a.position - b.position ||
        a.title.localeCompare(b.title, "ru", { sensitivity: "base" }),
    );

  if (!visible || children.length === 0) return null;

  return (
    <KbDocSection title="Подстраницы" count={children.length}>
      <ul className="-mx-2 flex flex-col gap-0.5">
        {children.slice(0, limit).map((row) => (
          <li key={row.id}>
            <Link
              href={`/knowledge/${row.slug}`}
              className="group/title flex min-h-9 items-center gap-2.5 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-accent"
            >
              <KbPageIcon icon={row.icon} color={row.icon_color} size={16} />
              <span className="line-clamp-2 min-w-0 flex-1 break-words transition-colors group-hover/title:text-brand">
                {row.title || "Без названия"}
              </span>
              <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground" />
            </Link>
          </li>
        ))}
      </ul>
      {children.length > limit && (
        <Button
          variant="ghost"
          size="sm"
          className="self-start"
          onClick={() => setShown({ pageId, limit: limit + 50 })}
        >
          Показать ещё {Math.min(50, children.length - limit)}
          <span className="text-muted-foreground">из {children.length}</span>
        </Button>
      )}
    </KbDocSection>
  );
}
