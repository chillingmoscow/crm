"use client";

import { useState, type ReactNode } from "react";
import { AtSign, Car, Heart, Mail, MessageCircle, Phone, Plus, Send, X } from "lucide-react";
import { MultiOptionPicker } from "@/components/shared/multi-option-picker";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { DrawerSection } from "@/components/ui/drawer-blocks";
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
import type { GuestEditable, GuestLogin } from "@/lib/guests/types";

/**
 * Форма карточки гостя по разделам: «Основное» (фото, имя, фамилия, пол, день
 * рождения днём и месяцем — год не спрашиваем и не трогаем), «Контакты» (одна кнопка
 * «Добавить» со списком видов: телефон с маской, Telegram, WhatsApp, Instagram, почта;
 * сердечко — предпочтительный способ связи), «Автомобили» (номера для пропуска), «О госте» (варианты из базы гостей в
 * Notion и заметки), «Отметки» (постоянный, Face ID), «Исключения из правил» (только
 * владелец). Отношение к алкоголю, привычки по чекам и кальянные предпочтения сюда не
 * входят: их дадут анализ чеков Quick Resto и Telegram-бот.
 */

type Draft = GuestEditable;
type SetDraft = (fn: (d: Draft) => Draft) => void;
const NONE = "__none";

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 text-sm">
      <span className="font-medium">{label}</span>
      {children}
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </div>
  );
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

function ManyOf({ label, value, options, onChange, disabled, hint }: {
  label: string;
  value: string[] | undefined;
  options: readonly string[];
  onChange: (v: string[]) => void;
  disabled?: boolean;
  hint?: string;
}) {
  const all = withCurrent(options, value);
  return (
    <Field label={label} hint={hint}>
      <MultiOptionPicker
        label={label}
        options={all.map((o) => ({ id: o, label: o }))}
        selectedIds={value ?? []}
        onChange={(ids) => onChange(all.filter((o) => ids.includes(o)))}
        disabled={disabled}
        placeholder="Не указано"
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

/**
 * Контакты строками: телефоны и почта (из текста «Контактов»), логины мессенджеров.
 * Текст «Контактов» без телефонов и почты — строкой «Прочее», если в нём что-то было.
 * Старое поле Instagram показывается строкой Instagram и при правке переезжает в логины.
 * Сердечко у строки — предпочтительный способ связи (по виду, поле `channels`).
 */
function Contacts({ draft, setDraft }: { draft: Draft; setDraft: SetDraft }) {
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
  const preferred = new Set(draft.channels ?? []);
  const emit = (r: Row[], o: string) => {
    setDraft((d) => ({
      ...d,
      contacts: joinContacts(
        r.filter((x) => x.kind === "phone").map((x) => x.value),
        r.filter((x) => x.kind === "email").map((x) => x.value),
        o,
      ),
      logins: r
        .filter((x): x is Row & { kind: LoginKind } => isLogin(x.kind) && x.value.trim() !== "")
        .map((x) => ({ kind: x.kind, value: x.value.trim() })),
      // Старое поле Instagram — теперь строкой среди логинов.
      ...(d.instagram ? { instagram: null } : {}),
    }));
  };
  const update = (r: Row[]) => {
    setRows(r);
    emit(r, other);
  };
  const add = (kind: ContactKind) => {
    setRows((r) => [...r, { key: next, kind, value: "" }]);
    setNext((n) => n + 1);
  };
  const togglePreferred = (kind: ContactKind) => {
    const label = CONTACT_LABEL[kind];
    setDraft((d) => {
      const cur = d.channels ?? [];
      return { ...d, channels: cur.includes(label) ? cur.filter((c) => c !== label) : [...cur, label] };
    });
  };
  return (
    <DrawerSection
      title="Контакты"
      actions={
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" size="sm"><Plus />Добавить</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {CONTACT_KINDS.map((k) => (
              <DropdownMenuItem key={k} onSelect={() => add(k)}>
                {ICON[k]}
                {CONTACT_LABEL[k]}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      }
    >
      {rows.length === 0 && !other && <p className="text-sm text-muted-foreground">Контактов пока нет</p>}
      {rows.length > 0 && (
        <div className="flex flex-col gap-2">
          {rows.map((r) => {
            const label = CONTACT_LABEL[r.kind];
            const liked = preferred.has(label);
            const set = (value: string) => update(rows.map((x) => (x.key === r.key ? { ...x, value } : x)));
            return (
              <div key={r.key} className="flex items-center gap-2">
                <span className="flex w-28 shrink-0 items-center gap-2 text-sm text-muted-foreground">
                  {ICON[r.kind]}
                  {label}
                </span>
                {r.kind === "phone" ? (
                  <PhoneInput value={r.value} onChange={set} aria-label={label} className="min-w-0 flex-1" />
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
                  onClick={() => togglePreferred(r.kind)}
                >
                  <Heart className={cn(liked && "fill-current text-rose-500")} />
                </Button>
                <Button type="button" variant="ghost" size="icon" aria-label={`Убрать: ${label}`} data-tip="Убрать" onClick={() => update(rows.filter((x) => x.key !== r.key))}>
                  <X />
                </Button>
              </div>
            );
          })}
        </div>
      )}
      {other && (
        <Field label="Прочее" hint="Что было записано в контактах кроме телефонов и почты">
          <Textarea
            rows={2}
            maxLength={2000}
            value={other}
            onChange={(e) => {
              setOther(e.target.value);
              emit(rows, e.target.value);
            }}
          />
        </Field>
      )}
    </DrawerSection>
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
    <DrawerSection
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
    </DrawerSection>
  );
}

export function GuestForm({ draft, setDraft, isNew, canBenefits, photo }: {
  draft: Draft;
  setDraft: SetDraft;
  isNew: boolean;
  /** «Исключения из правил» меняет только владелец; остальные видят их без правки. */
  canBenefits: boolean;
  /** Фото и кнопки к нему — первой строкой раздела «Основное». */
  photo: ReactNode;
}) {
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  // Имя и фамилия — два поля, в базе одно `name` (поиск и показ имени — по нему).
  const [name, setName] = useState(() => splitName(draft.name));
  const setPart = (part: "first" | "last", v: string) => {
    const next = { ...name, [part]: v };
    setName(next);
    set("name", joinName(next.first, next.last));
  };
  return (
    <>
      <DrawerSection title="Основное">
        {photo}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Имя">
            <Input value={name.first} onChange={(e) => setPart("first", e.target.value)} maxLength={200} autoFocus={isNew} />
          </Field>
          <Field label="Фамилия">
            <Input value={name.last} onChange={(e) => setPart("last", e.target.value)} maxLength={280} />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <OneOf label="Пол" value={draft.gender} options={GUEST_GENDER} onChange={(v) => set("gender", v)} />
          <Field label="День рождения">
            <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2">
              <Select value={draft.day ? String(draft.day) : NONE} onValueChange={(v) => set("day", v === NONE ? null : Number(v))}>
                <SelectTrigger aria-label="День"><SelectValue placeholder="День" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>—</SelectItem>
                  {Array.from({ length: 31 }, (_, i) => <SelectItem key={i} value={String(i + 1)}>{i + 1}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={draft.month ? String(draft.month) : NONE} onValueChange={(v) => set("month", v === NONE ? null : Number(v))}>
                <SelectTrigger aria-label="Месяц"><SelectValue placeholder="Месяц" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>—</SelectItem>
                  {MONTHS_GENITIVE.map((m, i) => <SelectItem key={m} value={String(i + 1)}>{m}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </Field>
        </div>
      </DrawerSection>
      <Contacts draft={draft} setDraft={setDraft} />
      <Cars draft={draft} setDraft={setDraft} />
      <DrawerSection title="О госте">
        <OneOf label="Общительность" value={draft.sociability} options={GUEST_SOCIABILITY} onChange={(v) => set("sociability", v)} />
        <ManyOf label="Тип личности" value={draft.personality} options={GUEST_PERSONALITY} onChange={(v) => set("personality", v)} />
        <ManyOf label="Хобби" value={draft.hobbies} options={GUEST_HOBBIES} onChange={(v) => set("hobbies", v)} />
        <Field label="Место работы">
          <Input value={draft.work ?? ""} maxLength={4000} onChange={(e) => set("work", e.target.value || null)} />
        </Field>
        <OneOf label="Перемещения" value={draft.mobility} options={GUEST_MOBILITY} onChange={(v) => set("mobility", v)} />
        <Field label="Заметки">
          <Textarea rows={3} maxLength={4000} value={draft.note ?? ""} onChange={(e) => set("note", e.target.value || null)} />
        </Field>
      </DrawerSection>
      <DrawerSection title="Отметки">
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
      </DrawerSection>
      {(canBenefits || (draft.benefits?.length ?? 0) > 0) && (
        <DrawerSection title="Исключения из правил">
          <ManyOf
            label="Исключения из правил"
            value={draft.benefits}
            options={GUEST_BENEFITS}
            onChange={(v) => set("benefits", v)}
            disabled={!canBenefits}
            hint={canBenefits ? undefined : "Меняет только владелец"}
          />
        </DrawerSection>
      )}
    </>
  );
}
