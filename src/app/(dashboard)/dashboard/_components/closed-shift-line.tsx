import { loadClosedShiftLine } from "@/lib/home/closed-shift";

/** Чем закончилась последняя смена — под датой в шапке. Нет данных или сбой — строки нет. */
export async function ClosedShiftLine() {
  const line = await loadClosedShiftLine().catch((error) => {
    console.error("[home] closed shift:", error);
    return null;
  });
  return line ? <p className="mt-1 text-sm font-medium tabular-nums">{line}</p> : null;
}
