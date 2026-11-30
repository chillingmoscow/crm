"use client";

import { useState, type ReactNode } from "react";
import { AtSign, MessageCircle, Phone, Plus, Send, X } from "lucide-react";
import { MultiOptionPicker } from "@/components/shared/multi-option-picker";
import { Button } from "@/components/ui/button";
import { DrawerSection } from "@/components/ui/drawer-blocks";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PhoneInput } from "@/components/ui/phone-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  GUEST_ALCOHOL, GUEST_BENEFITS, GUEST_CHANNELS, GUEST_GENDER, GUEST_HOBBIES, GUEST_MOBILITY, GUEST_PERSONALITY,
  GUEST_SOCIABILITY, MONTHS_GENITIVE, joinContacts, splitContacts, withCurrent,
} from "@/lib/guests/options";
import type { GuestEditable, GuestLogin } from "@/lib/guests/types";

/**
 * Форма карточки гостя: имя, контакты отдельными строками («+ Телефон» с маской,
 * «+ Telegram», «+ WhatsApp», «+ Instagram»), день рождения днём и месяцем (год не
 * спрашиваем и не трогаем), пол, «Постоянный гость», Face ID, заметки; анкета
 * вариантами из базы гостей в Notion; «Исключения из правил» — только владелец.
 * Привычки по чекам и кальянные предпочтения сюда не входят: у них свои источники.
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
const LOGIN: Record<LoginKind, { label: string; icon: ReactNode; placeholder: string }> = {
  telegram: { label: "Telegram", icon: <Send className="size-4" />, placeholder: "@логин или номер" },
  whatsapp: { label: "WhatsApp", icon: <MessageCircle className="size-4" />, placeholder: "Номер или ссылка" },
  instagram: { label: "Instagram", icon: <AtSign className="size-4" />, placeholder: "@логин" },
};

type Row = { key: number; kind: "phone" | LoginKind; value: string };

/**
 * Контакты строками: телефоны (из текста «Контактов», с маской) и логины мессенджеров.
 * Текст «Контактов» без телефонов — строкой «Прочее», если в нём что-то было. Старое
 * поле Instagram показывается строкой Instagram и при правке переезжает в логины.
 */
function Contacts({ draft, setDraft }: { draft: Draft; setDraft: SetDraft }) {
  const [init] = useState(() => {
    const { phones, other } = splitContacts(draft.contacts);
    let n = 0;
    const rows: Row[] = [
      ...phones.map((p) => ({ key: n++, kind: "phone" as const, value: p })),
      ...(draft.logins ?? []).map((l) => ({ key: n++, kind: l.kind, value: l.value })),
    ];
    const legacy = draft.instagram?.trim();
    if (legacy && !rows.some((r) => r.kind === "instagram" && r.value === legacy)) rows.push({ key: n++, kind: "instagram", value: legacy });
    return { rows, other, next: n };
  });
  const [rows, setRows] = useState<Row[]>(init.rows);
  const [other, setOther] = useState(init.other);
  const [next, setNext] = useState(init.next);
  const emit = (r: Row[], o: string) => {
    setDraft((d) => ({
      ...d,
      contacts: joinContacts(r.filter((x) => x.kind === "phone").map((x) => x.value), o),
      logins: r
        .filter((x): x is Row & { kind: LoginKind } => x.kind !== "phone" && x.value.trim() !== "")
        .map((x) => ({ kind: x.kind, value: x.value.trim() })),
      // Старое поле Instagram — теперь строкой среди логинов.
      ...(d.instagram ? { instagram: null } : {}),
    }));
  };
  const update = (r: Row[]) => {
    setRows(r);
    emit(r, other);
  };
  const add = (kind: Row["kind"]) => {
    setRows((r) => [...r, { key: next, kind, value: kind === "phone" ? "" : "" }]);
    setNext((n) => n + 1);
  };
  return (
    <Field label="Контакты">
      {rows.length > 0 && (
        <div className="flex flex-col gap-2">
          {rows.map((r) => {
            const meta = r.kind === "phone" ? { label: "Телефон", icon: <Phone className="size-4" />, placeholder: "" } : LOGIN[r.kind];
            const set = (value: string) => update(rows.map((x) => (x.key === r.key ? { ...x, value } : x)));
            return (
              <div key={r.key} className="flex items-center gap-2">
                <span className="flex w-28 shrink-0 items-center gap-2 text-muted-foreground">
                  {meta.icon}
                  {meta.label}
                </span>
                {r.kind === "phone" ? (
                  <PhoneInput value={r.value} onChange={set} aria-label="Телефон" className="min-w-0 flex-1" />
                ) : (
                  <Input value={r.value} onChange={(e) => set(e.target.value)} placeholder={meta.placeholder} maxLength={200} aria-label={meta.label} className="min-w-0 flex-1" />
                )}
                <Button type="button" variant="ghost" size="icon" aria-label={`Убрать: ${meta.label}`} data-tip="Убрать" onClick={() => update(rows.filter((x) => x.key !== r.key))}>
                  <X />
                </Button>
              </div>
            );
          })}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => add("phone")}><Plus />Телефон</Button>
        {(Object.keys(LOGIN) as LoginKind[]).map((k) => (
          <Button key={k} type="button" variant="outline" size="sm" onClick={() => add(k)}><Plus />{LOGIN[k].label}</Button>
        ))}
      </div>
      {other && (
        <Field label="Прочее" hint="Что было записано в контактах кроме телефонов">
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
    </Field>
  );
}

export function GuestForm({ draft, setDraft, isNew, canBenefits }: {
  draft: Draft;
  setDraft: SetDraft;
  isNew: boolean;
  /** «Исключения из правил» меняет только владелец; остальные видят их без правки. */
  canBenefits: boolean;
}) {
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  return (
    <>
      <Field label="Имя гостя">
        <Input value={draft.name} onChange={(e) => set("name", e.target.value)} maxLength={500} autoFocus={isNew} />
      </Field>
      <Contacts draft={draft} setDraft={setDraft} />
      <Field label="День рождения">
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3">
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
      <OneOf label="Пол" value={draft.gender} options={GUEST_GENDER} onChange={(v) => set("gender", v)} />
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
      <Field label="Заметки">
        <Textarea rows={3} maxLength={4000} value={draft.note ?? ""} onChange={(e) => set("note", e.target.value || null)} />
      </Field>
      <DrawerSection title="О госте">
        <div className="flex flex-col gap-4">
          <OneOf label="Общительность" value={draft.sociability} options={GUEST_SOCIABILITY} onChange={(v) => set("sociability", v)} />
          <ManyOf label="Тип личности" value={draft.personality} options={GUEST_PERSONALITY} onChange={(v) => set("personality", v)} />
          <ManyOf label="Хобби" value={draft.hobbies} options={GUEST_HOBBIES} onChange={(v) => set("hobbies", v)} />
          <Field label="Место работы">
            <Input value={draft.work ?? ""} maxLength={4000} onChange={(e) => set("work", e.target.value || null)} />
          </Field>
          <OneOf label="Алкоголь" value={draft.alcohol} options={GUEST_ALCOHOL} onChange={(v) => set("alcohol", v)} />
          <OneOf label="Перемещения" value={draft.mobility} options={GUEST_MOBILITY} onChange={(v) => set("mobility", v)} />
          <ManyOf label="Каналы связи" value={draft.channels} options={GUEST_CHANNELS} onChange={(v) => set("channels", v)} />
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
