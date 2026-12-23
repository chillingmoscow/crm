import { same } from "../writeoffs.ts";

export type PayerPool = "shared" | "department" | "personal" | "excluded";

/** Кто платит по причине списания — теми же списками причин, что у журнала. */
export function payerHint(input: {
  reasonTitle: string | null;
  rules: { teamReasons: string[]; masterReasons: string[] };
  mastersDepartmentId: string | null;
}): { pool: PayerPool | null; key: string | null } {
  const reason = input.reasonTitle;
  if (reason && input.rules.teamReasons.some((s) => same(s) === same(reason)))
    return { pool: "shared", key: null };
  if (reason && input.rules.masterReasons.some((s) => same(s) === same(reason)))
    return input.mastersDepartmentId
      ? { pool: "department", key: input.mastersDepartmentId }
      : { pool: null, key: null };
  return { pool: "excluded", key: null };
}
