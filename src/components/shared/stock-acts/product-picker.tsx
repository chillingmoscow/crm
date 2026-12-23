"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Loader2, Search } from "lucide-react";

import { Input } from "@/components/ui/input";
import { actionErrorMessage, unwrapAction } from "@/lib/actions/result";
import type { ActFormProduct, ActKind } from "@/lib/stock/acts/form";
import { formatSmall } from "@/lib/stock/acts/processing";
import { filterProducts, PRODUCT_SEARCH_LIMIT } from "@/lib/stock/acts/product-search";
import { loadActProducts } from "@/app/(dashboard)/documents/writeoffs/acts-actions";
import { cn } from "@/lib/utils";
import { ProductKindLine } from "./product-kind";
import { PhotoButton, type ViewedPhoto } from "./product-photo";

const SEARCH_DELAY_MS = 250;

/**
 * Поиск позиции по каталогу заведения: название без учёта регистра и «ё», в выдаче — фото
 * крупно, что это (ингредиент, полуфабрикат, блюдо), категория и единица. У приготовления — только
 * то, что можно приготовить. Список —
 * под полем, не всплывающим окном: на телефоне так удобнее листать.
 * У переработки позиции шаблона уже загружены (`catalog`): поиск мгновенный, без запросов, а в
 * строке — остаток склада вместо категории.
 */
export function ProductPicker({
  venueId,
  mode = "writeoff",
  catalog,
  placeholder = "Найти позицию",
  onPick,
  onOpenPhoto,
  disabled,
  autoFocus,
}: {
  venueId: string;
  /** Приготовление ищет только полуфабрикаты и блюда. */
  mode?: ActKind;
  catalog?: {
    /** «loading», «ready» или текст ошибки. */
    state: string;
    products: Array<ActFormProduct & { stock: number | null }>;
    /** Уже в акте: второй раз не добавляем, количество правят в строке. */
    taken: readonly string[];
    onRetry: () => void;
  };
  placeholder?: string;
  onPick: (product: ActFormProduct) => void;
  /** Нажали на фото в выдаче: показать крупно, не выбирая позицию. */
  onOpenPhoto: (photo: ViewedPhoto) => void;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [found, setState] = useState<
    | { kind: "idle" }
    | { kind: "loading" }
    | { kind: "ready"; items: ActFormProduct[]; query: string }
    | { kind: "error"; message: string }
  >({ kind: "idle" });
  const seq = useRef(0);
  const local = catalog !== undefined;
  const products = catalog?.products;
  const matches = useMemo(
    () => (products && query.trim().length >= 2 ? filterProducts(products, query).slice(0, PRODUCT_SEARCH_LIMIT) : []),
    [products, query],
  );
  const state: typeof found = !catalog
    ? found
    : query.trim().length < 2
      ? { kind: "idle" }
      : catalog.state === "loading"
        ? { kind: "loading" }
        : { kind: "ready", items: matches, query };
  const stockOf = new Map(catalog ? matches.map((p) => [p.id, p.stock]) : []);

  useEffect(() => {
    if (local || mode === "processing") return;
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
              query,
              items: items.map((p) => ({
                id: p.id,
                name: p.name,
                kind: p.kind,
                unitName: p.unitName,
                groupName: p.groupName,
                photoUrl: p.photoUrl,
                photoFullUrl: p.photoFullUrl,
              })),
            });
        })
        .catch((e: unknown) => {
          if (n === seq.current)
            setState({ kind: "error", message: actionErrorMessage(e, "Не удалось найти позиции") });
        });
    }, SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query, venueId, mode, local]);

  const pick = (product: ActFormProduct) => {
    onPick(product);
    // Поиск остаётся на месте — для следующей позиции.
    setQuery("");
    setState({ kind: "idle" });
  };
  const listRef = useRef<HTMLUListElement>(null);
  /** Enter: единственная найденная выбирается, из нескольких — курсор на первой. Прежняя выдача не в счёт. */
  const onEnter = () => {
    if (state.kind !== "ready" || state.query !== query) return;
    const free = state.items.filter((p) => !catalog?.taken.includes(p.id));
    if (state.items.length === 1 && free.length === 1) pick(free[0]);
    else listRef.current?.querySelector<HTMLButtonElement>("button[data-pick]:not(:disabled)")?.focus();
  };

  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input
          id={id}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            onEnter();
          }}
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
        {catalog && catalog.state !== "ready" && catalog.state !== "loading" && (
          <p role="alert" className="flex flex-wrap items-center gap-x-2 text-xs text-destructive">
            <span>{catalog.state}</span>
            <button type="button" className="text-[13px] text-brand hover:underline" onClick={catalog.onRetry}>
              Повторить
            </button>
          </p>
        )}
        {state.kind === "ready" && state.items.length === 0 && (!catalog || catalog.state === "ready") && (
          <p className="text-[13px] text-muted-foreground">
            {mode === "cooking"
              ? "Ничего не нашлось. Приготовить можно полуфабрикат или блюдо"
              : catalog
                ? "Ничего не нашлось. Здесь только позиции из шаблона переработки"
                : "Ничего не нашлось. Попробуйте часть названия"}
          </p>
        )}
        {state.kind === "ready" && state.items.length > 0 && (
          <ul ref={listRef} className="divide-y divide-border overflow-hidden rounded-lg border">
            {state.items.map((p) => {
              const taken = catalog?.taken.includes(p.id) ?? false;
              const stock = stockOf.get(p.id) ?? null;
              return (
                <li key={p.id} className="flex min-w-0 items-center transition-colors hover:bg-accent">
                  {(!catalog || p.photoUrl) && (
                    <span className="shrink-0 py-2 pl-2">
                      <PhotoButton url={p.photoUrl} fullUrl={p.photoFullUrl} name={p.name} kind={p.kind} onOpen={onOpenPhoto} />
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={disabled || taken}
                    data-pick
                    onClick={() => pick(p)}
                    className={cn(
                      "flex min-w-0 flex-1 items-center p-2 pl-3 text-left disabled:opacity-60 focus-visible:bg-accent focus-visible:outline-none",
                      catalog ? "min-h-14" : "min-h-[72px]",
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-sm font-medium">{p.name}</span>
                      {!catalog ? (
                        <ProductKindLine kind={p.kind} rest={[p.groupName, p.unitName]} className="text-[13px]" />
                      ) : (
                        <span className="mt-0.5 block text-[13px] tabular-nums text-muted-foreground">
                          {taken
                            ? "Уже в акте"
                            : stock === null
                              ? p.groupName
                              : stock > 0
                                ? `На складе ${formatSmall(stock, p.unitName)}`
                                : "Нет на складе"}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {state.kind === "ready" && state.items.length >= PRODUCT_SEARCH_LIMIT && (
          <p className="pt-2 text-[13px] text-muted-foreground">
            Показаны первые {PRODUCT_SEARCH_LIMIT}. Если нужной позиции нет, уточните название
          </p>
        )}
      </div>
    </div>
  );
}
