"use client";

import { cn } from "@/lib/utils";
import { StationScreen, StationSubtitle, StationTitle } from "./station-top";
import styles from "./workstation.module.css";

/** 16 точек разлёта: по кругу, через одну дальше (80 / 98 / 116 px). */
const BURST = Array.from({ length: 16 }, (_, i) => {
  const angle = (i / 16) * Math.PI * 2;
  const r = 80 + (i % 3) * 18;
  // Цвета по очереди, как в макете: янтарный, синий, зелёный.
  const tone = i % 3 === 0 ? "bg-amber-500" : i % 3 === 2 ? "bg-emerald-500" : "bg-brand";
  return { x: Math.round(Math.cos(angle) * r), y: Math.round(Math.sin(angle) * r), tone };
});

/**
 * «Станция „Стойка“ готова»: кольцо прорисовывается, галочка, точки
 * разлетаются, затем заголовок и подпись. Через ~3 с родитель переводит на ПИН.
 */
export function ActivatedScreen({ name, venueName }: { name: string; venueName: string }) {
  return (
    <StationScreen top="Sheerly · Рабочая станция">
      <div className="relative size-32" aria-hidden>
        <svg viewBox="0 0 100 100" className="absolute inset-0">
          <circle
            className={cn(styles.okRing, "stroke-brand")}
            cx="50"
            cy="50"
            r="45"
            fill="none"
            strokeWidth="5"
            strokeLinecap="round"
            transform="rotate(-90 50 50)"
          />
          <path
            className={cn(styles.okTick, "stroke-brand")}
            d="M31 52 L45 65 L70 38"
            fill="none"
            strokeWidth="6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        {BURST.map((b, i) => (
          <i
            key={i}
            className={cn(styles.burst, b.tone)}
            style={{ "--x": `${b.x}px`, "--y": `${b.y}px` } as React.CSSProperties}
          />
        ))}
      </div>
      <StationTitle className={cn(styles.up, "mt-[22px]")} style={{ animationDelay: "1.3s" }}>
        {name ? `Станция «${name}» готова` : "Станция готова"}
      </StationTitle>
      <StationSubtitle className={styles.up} style={{ animationDelay: "1.55s" }}>
        {[venueName, "теперь здесь входят по ПИНу"].filter(Boolean).join(" · ")}
      </StationSubtitle>
    </StationScreen>
  );
}
