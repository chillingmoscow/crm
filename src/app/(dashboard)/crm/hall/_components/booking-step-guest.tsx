"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Plus, Search, X } from "lucide-react";
import { PersonAvatar } from "@/components/people/person-avatar";
import { Button } from "@/components/ui/button";
import { DrawerSection } from "@/components/ui/drawer-blocks";
import { Input } from "@/components/ui/input";
import { StatusBadge } from "@/components/ui/status-badge";
import { unwrapAction } from "@/lib/actions/result";
import { formatPhoneDisplay } from "@/lib/format/phone";
import { contactValid, newGuestFromQuery, type BookingGuest, type ContactKind } from "@/lib/hall/booking";
import { guestVisitsText, type GuestHit } from "@/lib/hall/map";
import type { HallTable } from "@/lib/hall/types";
import { cn } from "@/lib/utils";
import { searchGuests } from "./hall-actions";
import { GuestBriefLine, GuestHitBadges, GuestHitStatus, GuestMarks } from "./table-card";

type NewGuest = Extract<BookingGuest, { kind: "new" }>;

const CONTACTS: { kind: ContactKind; label: string; placeholder: string }[] = [
  { kind: "phone", label: "Телефон", placeholder: "+7 999 123-45-67" },
  { kind: "telegram", label: "Telegram", placeholder: "@логин" },
  { kind: "whatsapp", label: "WhatsApp", placeholder: "+7 … или имя в WhatsApp" },
  { kind: "instagram", label: "Instagram", placeholder: "@логин" },
];

/**
 * «любимый стол 3» / «любимые столы 3, V1» по резервам — коротко для строки подсказки. Если
 * выжимка портрета знает любимый стол (по чекам и резервам), он — во второй строке.
 */
function favText(g: GuestHit, tables: HallTable[]): string | null {
  if (g.stats.brief?.table) return null;
  const codes = g.favTableIds.map((id) => tables.find((t) => t.id === id)?.code).filter((c): c is string => !!c);
  if (!codes.length) return null;
  return `${codes.length > 1 ? "любимые столы" : "любимый стол"} ${codes.join(", ")}`;
}

/**
 * Шаг «Гость»: поиск по имени, телефону или @логину; в подсказках всегда
 * есть «Новый гость» (Enter без находок — он же). Новый гость — имя и
 * необязательный контакт; телефон можно дописать после звонка в «Деталях».
 */
export function BookingStepGuest({
  value,
  onChange,
  onContinue,
  tables,
  notFound = false,
  title = "Кто резервирует",
  hint = "Начните вводить имя, телефон или логин. Если гостя нет в базе, в подсказках появится «Новый гость».",
  autoFocus = true,
}: {
  value: BookingGuest | null;
  onChange: (guest: BookingGuest | null) => void;
  /** Enter в имени нового гостя — к следующему шагу. */
  onContinue: () => void;
  /** Столы дня — подписи любимых столов. */
  tables: HallTable[];
  /** Бронь открыли по ссылке на гостя, а его нет (удалён, в архиве, другой аккаунт). */
  notFound?: boolean;
  /** Заголовок раздела: «Кто резервирует», в панели посадки без гостя — «Гость». */
  title?: string;
  /** Строка под поиском (одна, не меняется). */
  hint?: string;
  /** Фокус в поиск при показе (шаг брони); в карточке посадки — нет, там сначала просмотр. */
  autoFocus?: boolean;
}) {
  if (value?.kind === "existing") {
    const g = value.guest;
    const fav = g.favTableIds.map((id) => tables.find((t) => t.id === id)).filter((t): t is HallTable => !!t);
    return (
      <>
        <DrawerSection title={title}>
          <PickedGuest guest={g} onClear={() => onChange(null)} />
        </DrawerSection>
        {fav.length > 0 && (
          <DrawerSection title="Что важно знать">
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
              <dt className="text-muted-foreground">Любимые столы</dt>
              <dd>{fav.map((t) => `${t.code} · ${t.name}`).join(", ")}</dd>
            </dl>
          </DrawerSection>
        )}
      </>
    );
  }
  return (
    <DrawerSection title={title}>
      {notFound && (
        <p role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm">
          Гостя из ссылки не нашли: возможно, он в архиве. Найдите гостя в базе или заведите нового.
        </p>
      )}
      {value?.kind === "new" ? (
        <NewGuestFields value={value} onChange={onChange} onContinue={onContinue} />
      ) : (
        <GuestCombobox
          tables={tables}
          onPick={(g) => onChange({ kind: "existing", guest: g })}
          onNew={(q) => onChange(newGuestFromQuery(q))}
          hint={hint}
          autoFocus={autoFocus}
        />
      )}
    </DrawerSection>
  );
}

/**
 * Поиск гостя с подсказками (combobox): стрелки, Enter — подсвеченная строка
 * (первая находка или «Новый гость»). Все id — от `useId`: подсказки этого
 * поля не попадут в другой поиск на странице.
 */
function GuestCombobox({
  tables,
  onPick,
  onNew,
  hint,
  autoFocus,
}: {
  tables: HallTable[];
  onPick: (g: GuestHit) => void;
  onNew: (query: string) => void;
  hint: string;
  autoFocus: boolean;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ q: string; hits: GuestHit[] | null } | null>(null);
  const [open, setOpen] = useState(false);
  const [hl, setHl] = useState(0);
  const seq = useRef(0);
  const q = query.trim();

  useEffect(() => {
    const n = ++seq.current;
    if (q.length < 2) {
      setResult(null);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const found = unwrapAction(await searchGuests(q));
        if (n === seq.current) setResult({ q, hits: found.slice(0, 5) });
      } catch {
        if (n === seq.current) setResult({ q, hits: null });
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [q]);

  const ready = result !== null && result.q === q;
  const hits = ready ? result.hits ?? [] : [];
  const failed = ready && result.hits === null;
  // Строки: находки и «Новый гость» последней.
  const rows = ready ? hits.length + 1 : 0;
  const shown = open && q.length >= 2 && ready;
  const optionId = (i: number) => `${id}-opt-${i}`;

  useEffect(() => setHl(0), [result]);

  const choose = (i: number) => {
    if (i < hits.length) onPick(hits[i]);
    else onNew(q);
  };

  return (
    <div className="relative">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          autoFocus={autoFocus}
          role="combobox"
          aria-expanded={shown}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={shown ? optionId(hl) : undefined}
          aria-label="Найти гостя"
          autoComplete="off"
          placeholder="Имя, телефон или @логин"
          className="pl-9"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={(e) => {
            if (!shown) return;
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setHl((i) => Math.max(0, Math.min(rows - 1, i + (e.key === "ArrowDown" ? 1 : -1))));
            } else if (e.key === "Enter") {
              e.preventDefault();
              choose(hl);
            } else if (e.key === "Escape") {
              e.preventDefault();
              setOpen(false);
            }
          }}
        />
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{hint}</p>
      <div
        id={listId}
        role="listbox"
        aria-label="Гости"
        tabIndex={-1}
        inert={!shown}
        className={cn(
          "absolute inset-x-0 top-[calc(2.5rem+6px)] z-20 overflow-hidden rounded-[10px] border bg-popover p-1 text-popover-foreground shadow-md",
          "origin-top transition-[opacity,transform] duration-150 ease-in",
          shown ? "translate-y-0 scale-100 opacity-100 duration-300 ease-[var(--ease-soft)]" : "pointer-events-none -translate-y-1 scale-[0.98] opacity-0",
        )}
      >
        {failed && <p className="px-3 py-2 text-xs text-destructive">Не удалось найти гостей. Повторите</p>}
        {hits.map((g, i) => (
          <div
            key={g.id}
            id={optionId(i)}
            role="option"
            aria-selected={i === hl}
            onMouseDown={(e) => {
              e.preventDefault();
              choose(i);
            }}
            onMouseMove={() => hl !== i && setHl(i)}
            className={cn("flex cursor-pointer items-center gap-3 rounded-md px-2 py-2", i === hl && "bg-accent")}
          >
            <PersonAvatar name={g.name} size="md" interactive={false} />
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-center gap-1">
                <span className="line-clamp-2 break-words text-sm font-medium">{g.name}</span>
                <GuestMarks guest={g} />
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                {[g.phone && formatPhoneDisplay(g.phone), g.group, guestVisitsText(g.stats), favText(g, tables)].filter(Boolean).join(" · ")}
              </span>
              <GuestBriefLine guest={g} />
            </span>
            <GuestHitBadges guest={g} />
          </div>
        ))}
        {ready && (
          <div
            id={optionId(hits.length)}
            role="option"
            aria-selected={hl === hits.length}
            onMouseDown={(e) => {
              e.preventDefault();
              choose(hits.length);
            }}
            onMouseMove={() => hl !== hits.length && setHl(hits.length)}
            className={cn("flex cursor-pointer items-center gap-3 rounded-md px-2 py-2", hl === hits.length && "bg-accent")}
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <Plus className="size-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">Новый гость</span>
              <span className="block truncate text-xs text-muted-foreground">
                {hits.length ? "никто не подошёл" : "в базе не найден"}: «{q}»
              </span>
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

function NewGuestFields({
  value,
  onChange,
  onContinue,
}: {
  value: NewGuest;
  onChange: (guest: BookingGuest | null) => void;
  onContinue: () => void;
}) {
  const id = useId();
  const current = CONTACTS.find((c) => c.kind === value.contactKind) ?? CONTACTS[0];
  const contactOk = contactValid(value.contactKind, value.contact);
  const set = (patch: Partial<NewGuest>) => onChange({ ...value, ...patch });
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <StatusBadge tone="neutral">Новый гость</StatusBadge>
        <Button variant="ghost" size="sm" className="ml-auto" onClick={() => onChange(null)}>
          Искать в базе
        </Button>
      </div>
      <div>
        <label htmlFor={`${id}-name`} className="mb-2 block text-sm font-medium">
          Имя
        </label>
        <Input
          id={`${id}-name`}
          autoFocus={!value.name}
          autoComplete="off"
          placeholder="Как обращаться к гостю"
          value={value.name}
          onChange={(e) => set({ name: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter" && value.name.trim()) {
              e.preventDefault();
              onContinue();
            }
          }}
        />
      </div>
      <div>
        <div className="mb-2 flex justify-between text-sm font-medium">
          <label htmlFor={`${id}-contact`}>Как связаться</label>
          <span className="font-normal text-muted-foreground">необязательно</span>
        </div>
        <div role="group" aria-label="Вид контакта" className="mb-2 inline-flex h-9 items-center gap-1 rounded-md bg-muted/55 p-1">
          {CONTACTS.map((c) => (
            <button
              key={c.kind}
              type="button"
              aria-pressed={value.contactKind === c.kind}
              onClick={() => set({ contactKind: c.kind })}
              className={cn(
                "h-full whitespace-nowrap rounded-[6px] px-3 text-sm text-muted-foreground transition-colors duration-200 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                value.contactKind === c.kind && "bg-background text-brand shadow-sm hover:text-brand",
              )}
            >
              {c.label}
            </button>
          ))}
        </div>
        <Input
          id={`${id}-contact`}
          autoFocus={!!value.name && !value.contact}
          autoComplete="off"
          inputMode={value.contactKind === "phone" ? "tel" : "text"}
          placeholder={current.placeholder}
          value={value.contact}
          aria-invalid={!contactOk || undefined}
          aria-describedby={`${id}-contact-hint`}
          onChange={(e) => set({ contact: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter" && value.name.trim() && contactOk) {
              e.preventDefault();
              onContinue();
            }
          }}
        />
        {/* Одна строка всегда на месте: меняется только её текст, блоки не прыгают. */}
        <p id={`${id}-contact-hint`} className={cn("mt-2 text-xs text-muted-foreground", !contactOk && "text-destructive")}>
          {!contactOk
            ? "Проверьте номер: нужно 10 цифр после +7"
            : value.contactKind === "phone"
              ? "Номер можно записать и после звонка, в последнем шаге"
              : "По этому контакту гостя найдут в следующий раз"}
        </p>
      </div>
    </div>
  );
}

function PickedGuest({ guest, onClear }: { guest: GuestHit; onClear: () => void }) {
  const { visits, late, avgLate } = guest.stats;
  return (
    <div className="motion-rise flex items-center gap-3 rounded-lg border px-3 py-2.5">
      <PersonAvatar name={guest.name} interactive={false} />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1">
          <span className="line-clamp-2 break-words text-sm font-semibold">{guest.name}</span>
          <GuestMarks guest={guest} />
          <GuestHitStatus guest={guest} />
        </div>
        <div className="truncate text-xs text-muted-foreground">
          {[
            guest.phone ? formatPhoneDisplay(guest.phone) : guest.hasPhone ? null : "контакт не указан",
            guestVisitsText(guest.stats),
            guest.group && guest.discount != null ? `${guest.group}, ${guest.discount} %` : guest.group,
          ].filter(Boolean).join(" · ")}
        </div>
        <GuestBriefLine guest={guest} />
        {guest.flags.oftenLate && visits > 0 && (
          <div className="text-xs text-amber-700 dark:text-amber-400">
            Опаздывает в {Math.round((late / visits) * 100)} % визитов
            {avgLate > 0 ? `, в среднем на ${Math.round(avgLate)} мин` : ""}
          </div>
        )}
      </div>
      <Button variant="ghost" size="icon" className="size-8 shrink-0" aria-label="Выбрать другого гостя" onClick={onClear}>
        <X />
      </Button>
    </div>
  );
}
