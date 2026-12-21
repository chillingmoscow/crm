import { toast } from "sonner";

import { formatInventoryQuantity } from "@/lib/format/amount";
import { formatComponentQuantity } from "@/lib/stock/acts/form";
import { formatSmall } from "@/lib/stock/acts/processing";
import type { Shortage } from "@/lib/stock/acts/post";

/**
 * «Акт проведён» — и чего не хватило на складе, если остаток ушёл в минус. У приготовления
 * нехватка — по компонентам, единица приходит вместе с ней (расход мелкий — до 5 знаков); у
 * списания — по позициям акта, единица — из его строк (`units`: название → единица); у
 * переработки — тоже, но в граммах (`small`).
 */
export function toastPosted(
  result: { shortages: Shortage[]; notice: string | null },
  units: ReadonlyMap<string, string | null>,
  small = false,
) {
  if (result.shortages.length)
    toast.warning("Акт проведён. На складе не хватало", {
      description: result.shortages
        .map(
          (s) =>
            `${s.name}: станет ${
              s.unitName !== undefined
                ? formatComponentQuantity(s.after, s.unitName)
                : (small ? formatSmall : formatInventoryQuantity)(s.after, units.get(s.name) ?? null)
            }`,
        )
        .join("; "),
    });
  else toast.success("Акт проведён");
  if (result.notice) toast.message(result.notice);
}
