"use client";

import { useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { CompareSwitch } from "@/components/shared/compare-switch";
import type { CompareMode } from "@/lib/finance/dashboard-compare";

/**
 * С чем сравнивать показатели недели. Выбор живёт в адресе (`?compare=year`), как на
 * финансовом дашборде; по умолчанию — прошлая неделя.
 */
export function HomeCompare({ value }: { value: CompareMode }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();

  const change = (mode: CompareMode) => {
    const params = new URLSearchParams(searchParams.toString());
    if (mode === "year") params.set("compare", "year");
    else params.delete("compare");
    const qs = params.toString();
    startTransition(() => router.push(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
  };

  return (
    <div aria-busy={pending} className="shrink-0">
      <CompareSwitch value={value} previousLabel="Прошлая неделя" onChange={change} disabled={pending} />
    </div>
  );
}
