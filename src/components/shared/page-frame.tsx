import type { HTMLAttributes, ReactNode } from "react";
import { CardBody, CardLayoutFrame } from "./card-layout";
import { cn } from "@/lib/utils";
import s from "./page-frame.module.css";

/** Shared content width and gutters, matching the payroll workspace. */
export function PageFrame({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn(s.frame, className)} {...props} />;
}

/**
 * Рамка карточки сущности: `PageFrame` на всю ширину, основная колонка
 * (шапка, вкладки, содержимое) не шире 1088px и справа боковая панель
 * «Сводка» (`aside`) — то, чего нет в формах: последние события, «О …»,
 * сводные цифры. Панель сворачивается в узкую полоску, без панели колонка
 * стоит по центру. Устройство и анимация — `card-layout.tsx`, правило —
 * docs/design-system.md, «Карточка сущности».
 */
export function ProfilePageFrame({
  aside,
  children,
  ...props
}: Omit<HTMLAttributes<HTMLDivElement>, "children"> & { aside?: ReactNode; children: ReactNode }) {
  return (
    <CardLayoutFrame {...props}>
      <CardBody aside={aside}>{children}</CardBody>
    </CardLayoutFrame>
  );
}
