"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Loader2, Package, Search } from "lucide-react";

import { Input } from "@/components/ui/input";
import { unwrapAction } from "@/lib/actions/result";
import type { ActFormProduct } from "@/lib/stock/acts/form";
import { cn } from "@/lib/utils";
import { loadActProducts } from "@/app/(dashboard)/documents/writeoffs/acts-actions";

const SEARCH_DELAY_MS = 250;

/** Фото позиции крупно: каталог Quick Resto или загруженное вручную; без фото — значок. */
export function ProductPhoto({ url, name, className }: { url: string | null; name: string; className?: string }) {
  return (
    <span
      className={cn(
        "flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-muted-foreground",
        className,
      )}
    >
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element -- постоянный адрес /api/media с кэшем браузера
        <img src={url} alt={name} loading="lazy" className="size-full object-cover" />
      ) : (
        <Package className="size-5" aria-hidden />
      )}
    </span>
  );
}

/**
 * Поиск позиции по каталогу заведения: название без учёта регистра и «ё», в выдаче — фото
 * крупно, категория и единица. У приготовления — только то, что можно приготовить. Список —
 * под полем, не всплывающим окном: на телефоне так удобнее листать.
 */
export function ProductPicker({
  venueId,
  mode = "writeoff",
  placeholder = "Найти позицию",
  onPick,
  disabled,
  autoFocus,
}: {
  venueId: string;
  /** Приготовление ищет только полуфабрикаты и порционные блюда. */
  mode?: "writeoff" | "cooking";
  placeholder?: string;
  onPick: (product: ActFormProduct) => void;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [state, setState] = useState<
    | { kind: "idle" }
    | { kind: "loading" }
    | { kind: "ready"; items: ActFormProduct[] }
    | { kind: "error"; message: string }
  >({ kind: "idle" });
  const seq = useRef(0);

  useEffect(() => {
    const text = query.trim();
    const n = ++seq.current;
    if (text.length < 2) {
      setState({ kind: "idle" });
      return;
    }
    setState((s) => (s.kind === "ready" ? s : { kind: "loading" }));
    const timer = window.setTimeout(() => {
      loadActProducts(venueId, text, mode)
        .then(unwrapAction)
        .then((items) => {
          if (n === seq.current)
            setState({
              kind: "ready",
              items: items.map((p) => ({
                id: p.id,
                name: p.name,
                unitName: p.unitName,
                groupName: p.groupName,
                photoUrl: p.photoUrl,
              })),
            });
        })
        .catch((e: unknown) => {
          if (n === seq.current)
            setState({ kind: "error", message: e instanceof Error ? e.message : "Не удалось найти позиции" });
        });
    }, SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query, venueId, mode]);

  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input
          id={id}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
          aria-controls={`${id}-results`}
          autoComplete="off"
          enterKeyHint="search"
          autoFocus={autoFocus}
          disabled={disabled}
          className="pl-9"
        />
        {state.kind === "loading" && (
          <Loader2 className="absolute right-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-muted-foreground" aria-hidden />
        )}
      </div>
      <div id={`${id}-results`} aria-live="polite">
        {state.kind === "error" && <p className="text-xs text-destructive">{state.message}</p>}
        {state.kind === "ready" && state.items.length === 0 && (
          <p className="text-[13px] text-muted-foreground">
            {mode === "cooking"
              ? "Ничего не нашлось. Приготовить можно полуфабрикат или порционное блюдо"
              : "Ничего не нашлось. Попробуйте часть названия"}
          </p>
        )}
        {state.kind === "ready" && state.items.length > 0 && (
          <ul className="divide-y divide-border overflow-hidden rounded-lg border">
            {state.items.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    onPick(p);
                    // Поиск остаётся на месте — для следующей позиции.
                    setQuery("");
                    setState({ kind: "idle" });
                  }}
                  className="flex w-full min-w-0 items-center gap-3 p-2 text-left transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                >
                  <ProductPhoto url={p.photoUrl} name={p.name} />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-medium">{p.name}</span>
                    <span className="block text-[13px] text-muted-foreground">
                      {[p.groupName, p.unitName].filter(Boolean).join(" · ") || "Без категории"}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
