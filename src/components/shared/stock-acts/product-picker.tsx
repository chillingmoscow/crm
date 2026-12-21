"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Loader2, Search } from "lucide-react";

import { Input } from "@/components/ui/input";
import { unwrapAction } from "@/lib/actions/result";
import type { ActFormProduct } from "@/lib/stock/acts/form";
import { PRODUCT_SEARCH_LIMIT } from "@/lib/stock/acts/product-search";
import { loadActProducts } from "@/app/(dashboard)/documents/writeoffs/acts-actions";
import { ProductKindLine } from "./product-kind";
import { PhotoButton, type ViewedPhoto } from "./product-photo";

const SEARCH_DELAY_MS = 250;

/**
 * Поиск позиции по каталогу заведения: название без учёта регистра и «ё», в выдаче — фото
 * крупно, что это (ингредиент, полуфабрикат, блюдо), категория и единица. У приготовления — только
 * то, что можно приготовить. Список —
 * под полем, не всплывающим окном: на телефоне так удобнее листать.
 */
export function ProductPicker({
  venueId,
  mode = "writeoff",
  placeholder = "Найти позицию",
  onPick,
  onOpenPhoto,
  disabled,
  autoFocus,
}: {
  venueId: string;
  /** Приготовление ищет только полуфабрикаты и блюда. */
  mode?: "writeoff" | "cooking";
  placeholder?: string;
  onPick: (product: ActFormProduct) => void;
  /** Нажали на фото в выдаче: показать крупно, не выбирая позицию. */
  onOpenPhoto: (photo: ViewedPhoto) => void;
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
              ? "Ничего не нашлось. Приготовить можно полуфабрикат или блюдо"
              : "Ничего не нашлось. Попробуйте часть названия"}
          </p>
        )}
        {state.kind === "ready" && state.items.length > 0 && (
          <ul className="divide-y divide-border overflow-hidden rounded-lg border">
            {state.items.map((p) => (
              <li key={p.id} className="flex min-w-0 items-center transition-colors hover:bg-accent">
                <span className="shrink-0 py-2 pl-2">
                  <PhotoButton url={p.photoUrl} fullUrl={p.photoFullUrl} name={p.name} onOpen={onOpenPhoto} />
                </span>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    onPick(p);
                    // Поиск остаётся на месте — для следующей позиции.
                    setQuery("");
                    setState({ kind: "idle" });
                  }}
                  className="flex min-h-[72px] min-w-0 flex-1 items-center p-2 pl-3 text-left focus-visible:bg-accent focus-visible:outline-none"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-medium">{p.name}</span>
                    <ProductKindLine kind={p.kind} rest={[p.groupName, p.unitName]} className="text-[13px]" />
                  </span>
                </button>
              </li>
            ))}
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
