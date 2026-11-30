/**
 * Mirrors the persisted automatic lateness rule (`private.payroll_lateness_fine`,
 * migration 438); preview only, no accounting writes.
 *
 * Ступени («до N минут — сумма») проверяются первыми, по возрастанию минут;
 * опоздание длиннее последней ступени считается формулой «сумма за каждые
 * начатые M минут» целиком, от нуля минут. Максимум за смену режет оба случая.
 */
export type LateTier = { minutes: number; amount: number };

export function previewLateness(
  elapsedSeconds: number,
  rule: {
    enabled: boolean;
    late_enabled: boolean;
    late_grace: number;
    late_step: number;
    late_amount: number;
    late_max: number;
    late_tiers?: LateTier[];
  },
) {
  const minutes = Math.max(0, Math.round(elapsedSeconds / 60));
  if (!rule.enabled || !rule.late_enabled)
    return { kind: "disabled" as const, minutes, amount: 0, tier: null, periods: 0 };
  if (!minutes) return { kind: "on_time" as const, minutes, amount: 0, tier: null, periods: 0 };
  if (minutes <= rule.late_grace)
    return { kind: "warning" as const, minutes, amount: 0, tier: null, periods: 0 };
  const tier =
    [...(rule.late_tiers ?? [])]
      .sort((a, b) => a.minutes - b.minutes)
      .find((t) => minutes <= t.minutes) ?? null;
  const periods = tier ? 0 : Math.ceil(minutes / Math.max(1, rule.late_step));
  const raw = tier ? tier.amount : periods * rule.late_amount;
  return {
    kind: "deduction" as const,
    minutes,
    amount: Math.min(raw, rule.late_max),
    tier,
    periods,
    capped: raw > rule.late_max,
  };
}
