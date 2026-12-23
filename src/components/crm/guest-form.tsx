"use client";

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { AtSign, Car, Heart, Mail, MessageCircle, Phone, Plus, Send, X } from "lucide-react";
import { MultiOptionPicker } from "@/components/shared/multi-option-picker";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { DrawerSection } from "@/components/ui/drawer-blocks";
import { DatePicker } from "@/components/ui/date-picker";
import { ProfileSection } from "@/components/shared/profile-section";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PhoneInput } from "@/components/ui/phone-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  CONTACT_KINDS, CONTACT_LABEL, GUEST_BENEFITS, GUEST_GENDER, GUEST_HOBBIES, GUEST_MOBILITY, GUEST_PERSONALITY,
  GUEST_SOCIABILITY, MONTHS_GENITIVE, PLATE_MAX, joinContacts, joinName, normalizePlates, splitContacts, splitName, withCurrent,
  type ContactKind,
} from "@/lib/guests/options";
import { cn } from "@/lib/utils";
import { GAMES_MAX, GAME_MAX_LENGTH, type GuestEditable, type GuestLogin } from "@/lib/guests/types";

/**
 * Форма карточки гостя по разделам: «Основное» (фото, имя, фамилия, пол, день
 * рождения — полной датой в календаре), «Контакты» (одна кнопка
 * «Добавить» со списком видов: телефон с маской, Telegram, WhatsApp, Instagram, почта;
 * сердечко — предпочтительный способ связи), «Автомобили» (номера для пропуска), «О госте» (варианты из базы гостей в
 * Notion; свободных заметок в форме нет — их ведут «Заметки сотрудников»), «Отметки» (постоянный, Face ID), «Исключения из правил» (только
 * владелец), «Игры» (настольные и PlayStation; на странице гостя — во вкладке
 * «Предпочтения»). Отношение к алкоголю, привычки по чекам и кальянные предпочтения сюда не
 * входят: их дадут анализ чеков Quick Resto и Telegram-бот.
 */

type Draft = GuestEditable;

/**
 * Раскладка разделов: в боковой панели (`drawer`) — плоские разделы `DrawerSection`,
 * на странице гостя (`page`) — отдельные карточки `ProfileSection`.
 */
const SectionLayout = createContext<"drawer" | "page">("drawer");
function Section({ title, description, actions, children }: Pick<ComponentProps<typeof DrawerSection>, "title" | "description" | "actions" | "children">) {
  const layout = useContext(SectionLayout);
  if (layout === "page")
    return (
      <ProfileSection title={title ?? ""} description={typeof description === "string" ? description : undefined} actions={actions}>
        <div className="flex flex-col gap-4">{children}</div>
      </ProfileSection>
    );
  return <DrawerSection title={title} description={description} actions={actions}>{children}</DrawerSection>;
}

/** Поля раздела: на странице — в две колонки, в узкой панели — столбцом. */
function Cols({ children }: { children: ReactNode }) {
  const layout = useContext(SectionLayout);
  return layout === "page" ? <div className="grid gap-4 sm:grid-cols-2">{children}</div> : <>{children}</>;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** День рождения для календаря: YYYY-MM-DD, только если записан год. */
function birthdayIso(d: Draft): string {
  return d.day && d.month && d.year ? `${d.year}-${pad(d.month)}-${pad(d.day)}` : "";
}

type SetDraft = (fn: (d: Draft) => Draft) => void;
const NONE = "__none";

function Field({ label, labelHidden = false, hint, error, id, className, children }: {
  label: string;
  /** Подпись не рисуется: её повторил бы заголовок раздела. Имя поля для чтения с экрана — у самого поля. */
  labelHidden?: boolean;
  hint?: string;
  /** Ошибка у поля — красной строкой вместо подсказки. */
  error?: string | null;
  /** id поля ввода: подпись становится `<label htmlFor>`. */
  id?: string;
  /** Место в сетке раздела (например, на две строки). */
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-2 text-sm", className)}>
      {labelHidden ? null : id ? <label htmlFor={id} className="font-medium">{label}</label> : <span className="font-medium">{label}</span>}
      {children}
      {error ? (
        <span role="alert" className="text-xs text-destructive">{error}</span>
      ) : (
        hint && <span className="text-xs text-muted-foreground">{hint}</span>
      )}
    </div>
  );
}

/**
 * Многострочное поле, которое растёт по тексту (без прокрутки внутри) и занимает свободную
 * высоту своей ячейки: в анкете на странице «Место работы» стоит рядом с «Типом личности» и
 * «Хобби» на две строки сетки. Высота по тексту — `min-height`, остальное добирает `flex-1`.
 */
function fitTextarea(el: HTMLTextAreaElement | null) {
  // Скрытая вкладка: мерить нечего — посчитаем, когда поле покажется (ResizeObserver ниже).
  if (!el || el.offsetWidth === 0) return;
  // Мерим высоту текста без растяжения ячейкой: на миг — нулевая высота без flex-grow.
  el.style.minHeight = "";
  el.style.flexGrow = "0";
  el.style.height = "0px";
  const height = el.scrollHeight + el.offsetHeight - el.clientHeight;
  el.style.height = "";
  el.style.flexGrow = "";
  el.style.minHeight = `${height}px`;
}
function GrowingTextarea({ className, value, ...props }: ComponentPropsWithoutRef<typeof Textarea>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => fitTextarea(ref.current), [value]);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    // Ширина меняет перенос строк — высоту по тексту считаем заново (только при смене ширины).
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fitTextarea(el);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return <Textarea {...props} ref={ref} value={value} rows={2} className={cn("min-h-[80px] flex-1", className)} />;
}

/** Один вариант из списка; «—» — не указано. Старое значение не из списка остаётся в списке. */
function OneOf({ label, value, options, onChange }: {
  label: string;
  value: string | null | undefined;
  options: readonly string[];
  onChange: (v: string | null) => void;
}) {
  const all = withCurrent(options, value);
  return (
    <Field label={label}>
      <Select value={value ?? NONE} onValueChange={(v) => onChange(v === NONE ? null : v)}>
        <SelectTrigger aria-label={label}>
          <SelectValue placeholder="Не указано" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>Не указано</SelectItem>
          {all.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}
        </SelectContent>
      </Select>
    </Field>
  );
}

function ManyOf({ label, labelHidden, value, options, onChange, disabled, hint }: {
  label: string;
  labelHidden?: boolean;
  value: string[] | undefined;
  options: readonly string[];
  onChange: (v: string[]) => void;
  disabled?: boolean;
  hint?: string;
}) {
  const all = withCurrent(options, value);
  return (
    <Field label={label} labelHidden={labelHidden} hint={hint}>
      <MultiOptionPicker
        label={label}
        options={all.map((o) => ({ id: o, label: o }))}
        selectedIds={value ?? []}
        onChange={(ids) => onChange(all.filter((o) => ids.includes(o)))}
        disabled={disabled}
        placeholder="Не указано"
        display="chips"
      />
    </Field>
  );
}

/** Подсказки для игр — значения, которые уже записаны у гостей аккаунта. */
export type GuestGameSuggestions = { boardGames: string[]; consoleGames: string[] };

/**
 * Список игр: варианты из базы гостей и свои — набранный текст, которого нет в
 * списке, добавляется строкой «Добавить «…»». Не больше 50 игр по 100 знаков (как
 * проверяет база); если записано больше, лишние можно только снять. Выбранное — в
 * порядке записи (как при чтении), варианты в списке — по алфавиту.
 */
function Games({ label, value, suggestions, onChange }: {
  label: string;
  value: string[] | undefined;
  suggestions: string[];
  onChange: (v: string[]) => void;
}) {
  const selected = value ?? [];
  const all = [...new Set([...suggestions, ...selected])].sort((a, b) => a.localeCompare(b, "ru"));
  return (
    <Field label={label} hint={selected.length >= GAMES_MAX ? `Не больше ${GAMES_MAX} игр` : undefined}>
      <MultiOptionPicker
        label={label}
        options={all.map((o) => ({ id: o, label: o }))}
        selectedIds={selected}
        onChange={onChange}
        onCreate={(v) => onChange([...selected, v])}
        createMaxLength={GAME_MAX_LENGTH}
        max={GAMES_MAX}
        keepOrder
        placeholder="Не указано"
        searchPlaceholder="Найти или добавить"
        display="chips"
      />
    </Field>
  );
}

type LoginKind = GuestLogin["kind"];
const ICON: Record<ContactKind, ReactNode> = {
  phone: <Phone className="size-4" />,
  telegram: <Send className="size-4" />,
  whatsapp: <MessageCircle className="size-4" />,
  instagram: <AtSign className="size-4" />,
  email: <Mail className="size-4" />,
};
const PLACEHOLDER: Record<ContactKind, string> = {
  phone: "",
  telegram: "@логин или номер",
  whatsapp: "Номер или ссылка",
  instagram: "@логин",
  email: "name@mail.ru",
};
const isLogin = (k: ContactKind): k is LoginKind => k === "telegram" || k === "whatsapp" || k === "instagram";

type Row = { key: number; kind: ContactKind; value: string };

/** Логинов мессенджеров у гостя — не больше (как проверяет база). */
const LOGINS_MAX = 20;

/**
 * Контакты строками: телефоны и почта (из текста «Контактов»), логины мессенджеров.
 * Текст «Контактов» без телефонов и почты — строкой «Прочее», если в нём что-то было.
 * Старое поле Instagram показывается строкой Instagram и при правке переезжает в логины.
 * Сердечко у строки — предпочтительный способ связи (по виду, поле `channels`); старые
 * отметки не из списка видов («Звонок») — тихими чипами с крестиком.
 *
 * Текст `contacts` пересобирается, только если правили телефоны, почту или «Прочее»:
 * правка Telegram, WhatsApp или Instagram (они в `logins`) его не трогает. Недописанный
 * телефон — ошибка у строки, сохранить нельзя (`onError`).
 */
function Contacts({ draft, setDraft, onError }: { draft: Draft; setDraft: SetDraft; onError: (error: boolean) => void }) {
  const [init] = useState(() => {
    const { phones, emails, other } = splitContacts(draft.contacts);
    let n = 0;
    const rows: Row[] = [
      ...phones.map((p) => ({ key: n++, kind: "phone" as const, value: p })),
      ...(draft.logins ?? []).map((l) => ({ key: n++, kind: l.kind as ContactKind, value: l.value })),
      ...emails.map((e) => ({ key: n++, kind: "email" as const, value: e })),
    ];
    const legacy = draft.instagram?.trim();
    if (legacy && !rows.some((r) => r.kind === "instagram" && r.value === legacy)) rows.push({ key: n++, kind: "instagram", value: legacy });
    return { rows, other, next: n };
  });
  const [rows, setRows] = useState<Row[]>(init.rows);
  const [other, setOther] = useState(init.other);
  const [next, setNext] = useState(init.next);
  // Строки телефонов, в которых что-то набрано, но номер не дописан (PhoneInput отдаёт "").
  const [partial, setPartial] = useState<ReadonlySet<number>>(() => new Set());
  const preferred = new Set(draft.channels ?? []);
  const kinds = new Set<string>(Object.values(CONTACT_LABEL));
  const legacyChannels = (draft.channels ?? []).filter((c) => !kinds.has(c));
  const logins = rows.filter((r) => isLogin(r.kind)).length;
  useEffect(() => onError(partial.size > 0), [partial, onError]);
  const emit = (r: Row[], o: string, contactsChanged: boolean, loginsChanged: boolean) => {
    setDraft((d) => ({
      ...d,
      ...(contactsChanged
        ? {
            contacts: joinContacts(
              r.filter((x) => x.kind === "phone").map((x) => x.value),
              r.filter((x) => x.kind === "email").map((x) => x.value),
              o,
            ),
          }
        : {}),
      ...(loginsChanged
        ? {
            logins: r
              .filter((x): x is Row & { kind: LoginKind } => isLogin(x.kind) && x.value.trim() !== "")
              .map((x) => ({ kind: x.kind, value: x.value.trim() })),
            // Старое поле Instagram — теперь строкой среди логинов.
            ...(d.instagram ? { instagram: null } : {}),
          }
        : {}),
    }));
  };
  const update = (r: Row[], changed: Row["kind"]) => {
    setRows(r);
    emit(r, other, !isLogin(changed), isLogin(changed));
  };
  const add = (kind: ContactKind) => {
    setRows((r) => [...r, { key: next, kind, value: "" }]);
    setNext((n) => n + 1);
  };
  const forgetPartial = (key: number) =>
    setPartial((p) => {
      if (!p.has(key)) return p;
      const n = new Set(p);
      n.delete(key);
      return n;
    });
  const togglePreferred = (label: string) => {
    setDraft((d) => {
      const cur = d.channels ?? [];
      return { ...d, channels: cur.includes(label) ? cur.filter((c) => c !== label) : [...cur, label] };
    });
  };
  return (
    <Section
      title="Контакты"
      actions={
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" size="sm"><Plus />Добавить</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {CONTACT_KINDS.map((k) => {
              const full = isLogin(k) && logins >= LOGINS_MAX;
              return (
                <DropdownMenuItem key={k} disabled={full} onSelect={() => add(k)}>
                  {ICON[k]}
                  {CONTACT_LABEL[k]}
                  {full && <span className="ml-auto text-xs text-muted-foreground">не больше {LOGINS_MAX}</span>}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      }
    >
      {rows.length === 0 && !other && legacyChannels.length === 0 && <p className="text-sm text-muted-foreground">Контактов пока нет</p>}
      {rows.length > 0 && (
        <div className="flex flex-col gap-3 sm:gap-2">
          {rows.map((r) => {
            const label = CONTACT_LABEL[r.kind];
            const liked = preferred.has(label);
            const set = (value: string) => update(rows.map((x) => (x.key === r.key ? { ...x, value } : x)), r.kind);
            const incomplete = r.kind === "phone" && partial.has(r.key);
            return (
              <div key={r.key} className="flex flex-col gap-1">
                {/* На телефоне подпись строкой выше: рядом с ней номер не помещался. */}
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 sm:flex-nowrap">
                  <span className="flex w-full shrink-0 items-center gap-2 sm:w-28 text-sm text-muted-foreground">
                    {ICON[r.kind]}
                    {label}
                  </span>
                  {r.kind === "phone" ? (
                    <PhoneInput
                      value={r.value}
                      onChange={set}
                      // Набрано, но не номер целиком: PhoneInput отдаёт "" — помним, чтобы не потерять молча.
                      onInput={(e) => {
                        const digits = e.currentTarget.value.replace(/\D/g, "");
                        setPartial((p) => {
                          const n = new Set(p);
                          if (digits.length > 1 && digits.length < 11) n.add(r.key);
                          else n.delete(r.key);
                          return n;
                        });
                      }}
                      aria-label={label}
                      aria-invalid={incomplete || undefined}
                      className="min-w-0 flex-1"
                    />
                  ) : (
                    <Input
                      value={r.value}
                      onChange={(e) => set(e.target.value)}
                      placeholder={PLACEHOLDER[r.kind]}
                      type={r.kind === "email" ? "email" : "text"}
                      maxLength={200}
                      aria-label={label}
                      className="min-w-0 flex-1"
                    />
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-pressed={liked}
                    aria-label={`Предпочтительный способ связи: ${label}`}
                    data-tip={liked ? "Предпочтительный способ связи" : "Отметить как предпочтительный"}
                    onClick={() => togglePreferred(label)}
                  >
                    <Heart className={cn(liked && "fill-current text-rose-500")} />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Убрать: ${label}`}
                    data-tip="Убрать"
                    onClick={() => {
                      forgetPartial(r.key);
                      update(rows.filter((x) => x.key !== r.key), r.kind);
                    }}
                  >
                    <X />
                  </Button>
                </div>
                {incomplete && <p role="alert" className="text-xs sm:pl-[120px] text-destructive">Допишите телефон или удалите строку</p>}
                {isLogin(r.kind) && r.value.length >= 200 && (
                  <p className="text-xs sm:pl-[120px] text-muted-foreground">Не больше 200 знаков</p>
                )}
              </div>
            );
          })}
        </div>
      )}
      {legacyChannels.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground">Ещё отмечено:</span>
          {legacyChannels.map((c) => (
            <span key={c} className="inline-flex h-6 items-center gap-1 rounded-md bg-muted pl-2 pr-1 text-xs">
              {c}
              <button
                type="button"
                aria-label={`Убрать отметку: ${c}`}
                className="flex size-4 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                onClick={() => togglePreferred(c)}
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      {other && (
        <Field label="Прочее" id="guest-contacts-other" hint="Что было записано в контактах кроме телефонов и почты">
          <Textarea
            id="guest-contacts-other"
            rows={2}
            maxLength={2000}
            value={other}
            onChange={(e) => {
              setOther(e.target.value);
              emit(rows, e.target.value, true, false);
            }}
          />
        </Field>
      )}
    </Section>
  );
}

/**
 * Автомобили гостя для пропуска: номер строкой, «Добавить номер», крестик. Номера пишутся
 * как в резерве — заглавными без пробелов, без повторов, до 20 (`normalizePlates`).
 */
function Cars({ draft, setDraft }: { draft: Draft; setDraft: SetDraft }) {
  const [rows, setRows] = useState<{ key: number; value: string }[]>(() => (draft.cars ?? []).map((value, key) => ({ key, value })));
  const [next, setNext] = useState(() => (draft.cars ?? []).length);
  const update = (r: { key: number; value: string }[]) => {
    setRows(r);
    setDraft((d) => ({ ...d, cars: normalizePlates(r.map((x) => x.value)) }));
  };
  return (
    <Section
      title="Автомобили"
      description="Для пропуска на парковку"
      actions={
        rows.length < 20 ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setRows((r) => [...r, { key: next, value: "" }]);
              setNext((n) => n + 1);
            }}
          >
            <Plus />
            Добавить номер
          </Button>
        ) : undefined
      }
    >
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Автомобилей пока нет</p>
      ) : (
        <div className="flex flex-col gap-2">
          {rows.map((r) => (
            <div key={r.key} className="flex items-center gap-2">
              <Car className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <Input
                aria-label="Номер автомобиля"
                placeholder="А123ВС77"
                maxLength={PLATE_MAX + 4}
                value={r.value}
                className="min-w-0 flex-1 font-mono uppercase tracking-wide"
                onChange={(e) => update(rows.map((x) => (x.key === r.key ? { ...x, value: e.target.value } : x)))}
              />
              <Button type="button" variant="ghost" size="icon" aria-label="Убрать номер" data-tip="Убрать" onClick={() => update(rows.filter((x) => x.key !== r.key))}>
                <X />
              </Button>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

/** Разделы формы. Страница гостя раскладывает их по вкладкам: «Основное», «О госте», «Предпочтения» (игры). */
export type GuestFormSection = "main" | "contacts" | "cars" | "about" | "marks" | "benefits" | "games";
const ALL_SECTIONS: GuestFormSection[] = ["main", "contacts", "cars", "about", "marks", "benefits"];

export function GuestForm({ draft, setDraft, isNew, canBenefits, photo, onInvalidChange, layout = "drawer", sections = ALL_SECTIONS, gameSuggestions }: {
  draft: Draft;
  setDraft: SetDraft;
  isNew: boolean;
  /** «Исключения из правил» меняет только владелец; остальные видят их без правки. */
  canBenefits: boolean;
  /** Фото и кнопки к нему — первой строкой раздела «Основное» (на странице гостя фото в шапке). */
  photo?: ReactNode;
  /** Есть ошибка у поля (недописанный телефон, нет имени) — «Сохранить» выключена. */
  onInvalidChange: (invalid: boolean) => void;
  /** `page` — разделы карточками на странице гостя; `drawer` — в боковой панели. */
  layout?: "drawer" | "page";
  /** Какие разделы показать (по умолчанию все, кроме «Игр»: они только на странице гостя). */
  sections?: GuestFormSection[];
  /** Подсказки для раздела «Игры»; пока не загрузились — только уже выбранные. */
  gameSuggestions?: GuestGameSuggestions;
}) {
  const show = (x: GuestFormSection) => sections.includes(x);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  // Имя и фамилия — два поля, в базе одно `name` (поиск и показ имени — по нему).
  const [name, setName] = useState(() => splitName(draft.name));
  const setPart = (part: "first" | "last", v: string) => {
    const next = { ...name, [part]: v };
    setName(next);
    set("name", joinName(next.first, next.last));
  };
  const nameError = !name.first.trim() && name.last.trim() ? "Укажите имя" : null;
  // День рождения — полной датой из календаря. Стёрли — уходят день, месяц и год.
  // Раньше год не спрашивали: такая запись видна подсказкой, пока не выберут дату целиком.
  const setBirthday = (iso: string) => {
    const [y, m, d] = iso ? iso.split("-").map(Number) : [];
    setDraft((old) => ({ ...old, day: d ?? null, month: m ?? null, year: y ?? null }));
  };
  const withoutYear =
    draft.day && draft.month && !draft.year ? `Записано без года: ${draft.day} ${MONTHS_GENITIVE[draft.month - 1] ?? ""}. Выберите дату целиком` : null;
  const [contactsInvalid, setContactsInvalid] = useState(false);
  // Ошибки — только у показанных разделов: имя проверяет «Основное», телефоны — «Контакты».
  const invalid = (show("contacts") && contactsInvalid) || (show("main") && !!nameError);
  useEffect(() => onInvalidChange(invalid), [invalid, onInvalidChange]);
  const thisYear = new Date().getFullYear();
  // На странице гостя анкета стоит во вкладке «О госте» — там раздел называется «Анкета».
  return (
    <SectionLayout.Provider value={layout}>
      {show("main") && (
      <Section title="Основное">
        {photo}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Имя" id="guest-first-name" error={nameError}>
            <Input id="guest-first-name" value={name.first} onChange={(e) => setPart("first", e.target.value)} maxLength={200} autoFocus={isNew} aria-invalid={!!nameError || undefined} />
          </Field>
          <Field label="Фамилия" id="guest-last-name">
            <Input id="guest-last-name" value={name.last} onChange={(e) => setPart("last", e.target.value)} maxLength={280} />
          </Field>
          <OneOf label="Пол" value={draft.gender} options={GUEST_GENDER} onChange={(v) => set("gender", v)} />
          <Field label="День рождения" id="guest-birthday" hint={withoutYear ?? undefined}>
            <DatePicker
              id="guest-birthday"
              value={birthdayIso(draft)}
              onChange={setBirthday}
              placeholder="Выберите дату"
              startYear={thisYear - 100}
              endYear={thisYear}
              toDate={new Date()}
            />
          </Field>
        </div>
      </Section>
      )}
      {show("contacts") && <Contacts draft={draft} setDraft={setDraft} onError={setContactsInvalid} />}
      {show("cars") && <Cars draft={draft} setDraft={setDraft} />}
      {show("about") && (
      <Section title={layout === "page" ? "Анкета" : "О госте"}>
        <Cols>
          {/* Сначала поля-списки, затем «Тип личности» и «Хобби» (растут чипами), а справа от
              них — «Место работы» на две строки сетки: длинный текст виден целиком. */}
          <OneOf label="Общительность" value={draft.sociability} options={GUEST_SOCIABILITY} onChange={(v) => set("sociability", v)} />
          <OneOf label="Перемещения" value={draft.mobility} options={GUEST_MOBILITY} onChange={(v) => set("mobility", v)} />
          <ManyOf label="Тип личности" value={draft.personality} options={GUEST_PERSONALITY} onChange={(v) => set("personality", v)} />
          <Field label="Место работы" id="guest-work" className="sm:row-span-2">
            <GrowingTextarea id="guest-work" value={draft.work ?? ""} maxLength={4000} onChange={(e) => set("work", e.target.value || null)} />
          </Field>
          <ManyOf label="Хобби" value={draft.hobbies} options={GUEST_HOBBIES} onChange={(v) => set("hobbies", v)} />
        </Cols>
      </Section>
      )}
      {show("marks") && (
      <Section title="Отметки">
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="guest-regular">Постоянный гость</Label>
          <Switch id="guest-regular" checked={draft.regular === true} onCheckedChange={(v) => set("regular", v)} />
        </div>
        <div className="flex items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <Label htmlFor="guest-face-id">Face ID</Label>
            <span className="text-xs text-muted-foreground">Гость заходит по Face ID — метка видна в «Резервах»</span>
          </div>
          <Switch id="guest-face-id" checked={draft.faceId === true} onCheckedChange={(v) => set("faceId", v)} />
        </div>
      </Section>
      )}
      {show("benefits") && (canBenefits || (draft.benefits?.length ?? 0) > 0) && (
        <Section title="Исключения из правил">
          <ManyOf
            label="Исключения из правил"
            labelHidden
            value={draft.benefits}
            options={GUEST_BENEFITS}
            onChange={(v) => set("benefits", v)}
            disabled={!canBenefits}
            hint={canBenefits ? undefined : "Меняет только владелец"}
          />
        </Section>
      )}
      {show("games") && (
        <Section title="Игры" description="Во что гость играет: выберите из списка или добавьте свой вариант">
          <Cols>
            <Games label="Настольные игры" value={draft.boardGames} suggestions={gameSuggestions?.boardGames ?? []} onChange={(v) => set("boardGames", v)} />
            <Games label="Игры PlayStation" value={draft.consoleGames} suggestions={gameSuggestions?.consoleGames ?? []} onChange={(v) => set("consoleGames", v)} />
          </Cols>
        </Section>
      )}
    </SectionLayout.Provider>
  );
}
