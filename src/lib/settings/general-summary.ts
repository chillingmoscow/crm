import { AMOUNT_ROUNDING_OPTIONS, type AmountRoundingScale } from "../format/amount.ts";

/** «До десятых, например 1 234,6 ₽» — что действует сейчас. */
export function roundingSummary(scale: AmountRoundingScale): string {
  const option = AMOUNT_ROUNDING_OPTIONS.find((o) => o.value === scale) ?? AMOUNT_ROUNDING_OPTIONS[1];
  return `${option.label}, например ${option.description}`;
}
