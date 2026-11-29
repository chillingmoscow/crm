import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import s from "./page-frame.module.css";

/** Shared content width and gutters, matching the payroll workspace. */
export function PageFrame({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn(s.frame, className)} {...props} />;
}

/**
 * Секции формы карточки: на узком экране одна колонка, а когда в рамке
 * помещаются две колонки от ~520px — секции идут в две колонки газетным
 * потоком (секция не рвётся). Прямые дети — секции (`ProfileSection` /
 * `FormSection`); вложенная `<form>` тоже годится — её секции встают в
 * общий поток. Ставится на любую вкладку, где секций больше одной.
 */
export const profileSectionsClassName = s.profileSections;

/**
 * Те же две колонки, но сеткой по строкам: для блоков, которые раскрываются
 * (аккордеоны). В газетном потоке раскрытый блок перескакивал бы в соседнюю
 * колонку.
 */
export const profileGridClassName = s.profileGrid;

/**
 * Рамка ширины для раскладки карточки, когда карточка стоит не в
 * `ProfilePageFrame` (экран дня внутри «Смен»): по ней секции решают, сколько
 * колонок.
 */
export const profileContainerClassName = s.profile;

/**
 * Рамка карточки сущности: `PageFrame` на всю ширину. Шапка и вкладки
 * прижаты влево, как у страниц-списков. Содержимое вкладки занимает всю
 * ширину: несколько секций — две колонки (`profileSectionsClassName`),
 * один блок (таблица, лента, панель) — во всю ширину. Узких колонок 720px
 * в карточке нет. См. docs/design-system.md, «Карточка сущности».
 */
export function ProfilePageFrame({
  className,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <PageFrame
      className={cn(s.profile, "flex min-w-0 flex-col gap-6", className)}
      {...props}
    >
      {children}
    </PageFrame>
  );
}
