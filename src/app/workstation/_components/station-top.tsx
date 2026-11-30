import { SheerlyMark } from "@/app/(auth)/_components/sheerly-logo";
import { cn } from "@/lib/utils";
import styles from "./workstation.module.css";

/** Подпись слева вверху: знак Sheerly и где мы («Sheerly · Рабочая станция»). */
export function StationTop({ children }: { children: React.ReactNode }) {
  return (
    <div className="absolute left-4 top-4 flex items-center gap-2 text-[13px] text-muted-foreground sm:left-[22px] sm:top-[18px]">
      <SheerlyMark className="h-[18px] w-auto shrink-0" />
      <span className="truncate">{children}</span>
    </div>
  );
}

/** Экран станции: всё по центру, при смене экрана — мягкое проявление. */
export function StationScreen({
  top,
  className,
  children,
}: {
  top: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      data-station-screen
      className={cn(
        styles.screen,
        "absolute inset-0 flex flex-col items-center justify-center px-4",
        className,
      )}
    >
      <StationTop>{top}</StationTop>
      {children}
    </div>
  );
}

/** Заголовок экрана станции: 34px, по центру. */
export function StationTitle({
  className,
  style,
  children,
}: {
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}) {
  return (
    <h1
      style={style}
      className={cn("text-center text-[34px] font-[650] leading-tight tracking-[-0.4px]", className)}>
      {children}
    </h1>
  );
}

/** Подпись под заголовком: 16px, muted, перенос поровну. */
export function StationSubtitle({
  className,
  style,
  children,
}: {
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}) {
  return (
    <p
      style={style}
      className={cn("mt-2 max-w-[440px] text-balance text-center text-base leading-[1.45] text-muted-foreground", className)}>
      {children}
    </p>
  );
}
