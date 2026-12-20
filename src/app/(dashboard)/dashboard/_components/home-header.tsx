"use client";

import { useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { PackageMinus } from "lucide-react";

import { CompareSwitch } from "@/components/shared/compare-switch";
import { Button } from "@/components/ui/button";
import type { CompareMode } from "@/lib/finance/dashboard-compare";

/**
 * Шапка главной: приветствие по времени суток («Доброе утро, Павел»), под
 * ним серым сегодняшняя дата («Пятница, 27 ноября»), справа — с чем сравнивать
 * показатели недели. Выбор живёт в адресе (`?compare=year`), как на
 * финансовом дашборде; по умолчанию — прошлая неделя. Кто оформляет списания,
 * видит кнопку «Списать»: она открывает форму акта в «Списаниях».
 */
export function HomeHeader({
  greeting,
  date,
  compare,
  canWriteOff = false,
}: {
  greeting: string;
  date: string;
  /** `null` — показателей недели нет, переключатель не нужен. */
  compare: CompareMode | null;
  /** Право оформлять списания: кнопка «Списать». */
  canWriteOff?: boolean;
}) {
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
    <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
      <div className="min-w-0">
        <h1 className="text-[28px] font-bold leading-[1.2] tracking-[-0.5px] sm:text-[36px]">{greeting}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{date}</p>
      </div>
      {compare || canWriteOff ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {compare ? (
            <div aria-busy={pending}>
              <CompareSwitch value={compare} previousLabel="Прошлая неделя" onChange={change} disabled={pending} />
            </div>
          ) : null}
          {canWriteOff ? (
            <Button asChild size="sm">
              <Link href="/stock/acts?new=1">
                <PackageMinus />
                Списать
              </Link>
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
