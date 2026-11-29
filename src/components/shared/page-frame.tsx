import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import s from "./page-frame.module.css";

/** Shared content width and gutters, matching the payroll workspace. */
export function PageFrame({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn(s.frame, className)} {...props} />;
}

/**
 * Контейнер секций формы в широкой карточке: одна колонка до 720px, а на
 * широком экране — две колонки секций. Прямые дети — секции
 * (`ProfileSection` / `FormSection`); вложенную `<form>` делают `contents`,
 * чтобы её секции встали в общий поток.
 */
export const profileSectionsClassName = s.profileSections;

/**
 * Рамка карточки сущности.
 *
 * - `layout="column"` (по умолчанию): `PageFrame` и одна колонка 720px по
 *   центру. В колонке стоят шапка, вкладки и содержимое всех вкладок,
 *   поэтому ширина не меняется при переключении.
 * - `layout="wide"` (проба, 29.11.2026): шапка и вкладки на всю ширину
 *   `PageFrame` и прижаты влево, как у страниц-списков. Таблицы во вкладках
 *   идут на всю ширину, формы — колонкой `max-w-[720px]` по левому краю
 *   (класс ставит сама вкладка). Рамка помечена `data-profile-layout="wide"`:
 *   по этой метке `ProfileTabsList` и общий журнал перестают центрироваться.
 *
 * См. docs/design-system.md, «Ширина контента».
 */
export function ProfilePageFrame({
  className,
  children,
  layout = "column",
  ...props
}: HTMLAttributes<HTMLDivElement> & { layout?: "column" | "wide" }) {
  if (layout === "wide") {
    return (
      <PageFrame
        data-profile-layout="wide"
        className={cn(s.profileWide, "flex min-w-0 flex-col gap-6", className)}
        {...props}
      >
        {children}
      </PageFrame>
    );
  }
  return (
    <PageFrame {...props}>
      <div
        className={cn(
          "mx-auto flex w-full min-w-0 max-w-[720px] flex-col gap-6",
          className,
        )}
      >
        {children}
      </div>
    </PageFrame>
  );
}
