"use client";

import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import type { MouseEvent } from "react";

import { cn } from "@/lib/utils";

import { PageBreadcrumb } from "./page-header-actions";

export type Crumb = {
  label: string;
  /** Нет `href` — звено без ссылки: раздел меню или текущая страница. */
  href?: string;
  /** Перехват перехода, например чтобы спросить про несохранённые изменения. */
  onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
};

/**
 * Хлебные крошки в верхней панели: «Раздел / Страница [/ Сущность]».
 * Последнее звено — текущая страница. Правила — `docs/design-system.md`,
 * раздел «Хлебные крошки».
 *
 * `back` — необязательный возврат туда, откуда пришли (`?from=…`): стрелка
 * перед путём. Сам путь от этого не меняется.
 */
export function Breadcrumbs({
  items,
  back,
}: {
  items: Crumb[];
  back?: { href: string; label: string };
}) {
  return (
    <PageBreadcrumb>
      <nav
        aria-label="Навигация по разделам"
        className="flex min-w-0 items-center gap-2 text-sm"
      >
        {back && (
          <Link
            href={back.href}
            aria-label={`Назад: ${back.label}`}
            data-tip={`Назад: ${back.label}`}
            className="touch-target -ml-1 grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <ChevronLeft className="size-4" />
          </Link>
        )}
        {items.map((item, index) => {
          const last = index === items.length - 1;
          // На телефоне в шапке ~190px: путь из трёх звеньев не помещался,
          // промежуточная ссылка сжималась до нуля, и оставалось «Люди / / Иван…».
          // Там раздел (корень без ссылки) уступает место: «Сотрудники / Иван…»
          // — ссылка назад по пути остаётся видна.
          const hideOnPhone = items.length > 2 && index === 0 && !item.href;
          const phoneHiddenSeparator = items.length > 2 && index === 1 && !items[0].href;
          // Корень пути («База знаний», «Люди») не сжимается — сжимаются
          // промежуточные звенья.
          // Коэффициенты сжатия — целые (4 у звеньев, 1 у текущей): при
          // сумме меньше единицы браузер раздаёт только эту долю нехватки
          // места, и путь из «корень / текущая» уезжал под поиск.
          const fit = cn(
            index === 0 ? "shrink-0" : "min-w-0 max-w-48 shrink-[4] truncate",
            hideOnPhone && "max-sm:hidden",
            // Ближайшее звено (ссылка назад по пути) на телефоне не сжимается:
            // «Сот… / Иван…» не читалось. Сокращается текущая страница — её
            // название и так стоит заголовком ниже.
            // Не шире 60% строки: длинное звено (страница базы после импорта)
            // иначе съедало место текущей целиком.
            index === items.length - 2 && index > 0 && "max-sm:max-w-full max-sm:shrink",
          );
          return (
            <span key={`${index}.${item.label}`} className="contents">
              {index > 0 && (
                <span aria-hidden="true" className={cn("shrink-0 text-muted-foreground", (phoneHiddenSeparator || last) && "max-sm:hidden")}>
                  /
                </span>
              )}
              {last ? (
                <span
                  aria-current="page"
                  // Текущая страница сжимается вчетверо медленнее предков:
                  // при нехватке места первыми обрезаются звенья пути.
                  // На телефоне текущая страница не пишется: она стоит
                  // заголовком ниже, а в полосе обрезалась многоточием.
                  className={cn("min-w-0 shrink truncate", index > 0 && "max-sm:hidden")}
                  data-tip={item.label}
                  data-tip-overflow
                >
                  {item.label}
                </span>
              ) : item.href ? (
                <Link
                  href={item.href}
                  onClick={item.onClick}
                  // Длинное название звена (страницы базы знаний после
                  // импорта) обрезается и не выталкивает текущую страницу.
                  className={`${fit} text-muted-foreground transition-colors hover:text-foreground`}
                  data-tip={item.label}
                  data-tip-overflow
                >
                  {item.label}
                </Link>
              ) : (
                <span
                  className={`${fit} text-muted-foreground`}
                  data-tip={item.label}
                  data-tip-overflow
                >
                  {item.label}
                </span>
              )}
            </span>
          );
        })}
      </nav>
    </PageBreadcrumb>
  );
}
