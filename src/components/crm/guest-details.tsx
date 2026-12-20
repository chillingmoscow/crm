"use client";

import type { ReactNode } from "react";
import { AtSign, CalendarClock, Car, Clock, Gem, Heart, Mail, MessageCircle, Phone, Quote, ScanFace, Send, StickyNote } from "lucide-react";
import { DrawerSection, DrawerSummary, DrawerSummaryItem } from "@/components/ui/drawer-blocks";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatPhoneDisplay } from "@/lib/format/phone";
import { lastVisitText } from "@/lib/guests/last-visit";
import { CONTACT_LABEL, splitContacts, type ContactKind } from "@/lib/guests/options";
import { formatGuestBirthday } from "@/lib/guests/source";
import type { GuestDetail, GuestFriend, GuestNote } from "@/lib/guests/types";
import { GuestFriendsEditor, GuestNoteComposer, GuestNotesFeed } from "./guest-notes";
import { cn } from "@/lib/utils";

/**
 * Просмотр карточки гостя («Детали») блоками: метки (постоянный, Face ID), «Контакты»
 * (иконки, сердечко — предпочтительный способ связи), «Автомобили» (номера для пропуска), «О госте» (заметка, день рождения,
 * анкета), «Визиты», «Исключения из правил». Пустые поля и пустые блоки не показываем.
 */

const ICON: Record<ContactKind, ReactNode> = {
  phone: <Phone />,
  telegram: <Send />,
  whatsapp: <MessageCircle />,
  instagram: <AtSign />,
  email: <Mail />,
};

function Chip({ children }: { children: ReactNode }) {
  return <span className="inline-flex h-6 items-center rounded-md bg-muted px-2 text-[13px]">{children}</span>;
}

function Rows({ rows }: { rows: { label: string; value: ReactNode }[] }) {
  if (rows.length === 0) return null;
  return (
    <dl className="grid grid-cols-[120px_minmax(0,1fr)] gap-x-3 gap-y-2.5 text-sm">
      {rows.map((r) => (
        <div key={r.label} className="contents">
          <dt className="pt-0.5 text-[13px] text-muted-foreground">{r.label}</dt>
          <dd className="min-w-0 break-words">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

const chips = (values: string[] | undefined) =>
  values && values.length > 0 ? <span className="flex flex-wrap gap-1.5">{values.map((v) => <Chip key={v}>{v}</Chip>)}</span> : null;

export function GuestDetails({ detail, onAddNote, onDeleteNote, onAddFriend, onRemoveFriend, findGuests }: {
  detail: GuestDetail;
  onAddNote: (body: string, id: string) => Promise<boolean>;
  onDeleteNote: (note: GuestNote) => Promise<void>;
  onAddFriend: (friend: GuestFriend) => Promise<void>;
  onRemoveFriend: (friend: GuestFriend) => Promise<void>;
  findGuests: (query: string) => Promise<GuestFriend[]>;
}) {
  const d = detail.data;
  const preferred = new Set(d.channels ?? []);
  // Старые отметки «Каналы связи» не из видов контактов («Звонок») — тихой строкой.
  const kinds = new Set<string>(Object.values(CONTACT_LABEL));
  const legacyChannels = (d.channels ?? []).filter((c) => !kinds.has(c));
  const heart = (kind: ContactKind) =>
    preferred.has(CONTACT_LABEL[kind]) ? (
      <Heart aria-label="Предпочтительный способ связи" className="mt-2 size-4 shrink-0 fill-current text-rose-500" />
    ) : undefined;

  const { phones, emails, other } = splitContacts(d.contacts);
  const contacts: { key: string; kind: ContactKind; value: string }[] = [
    ...phones.map((p) => ({ key: `p${p}`, kind: "phone" as const, value: formatPhoneDisplay(p) })),
    ...(d.logins ?? []).map((l, i) => ({ key: `l${i}`, kind: l.kind as ContactKind, value: l.value })),
    ...(d.instagram && !(d.logins ?? []).some((l) => l.kind === "instagram" && l.value === d.instagram)
      ? [{ key: "ig", kind: "instagram" as const, value: d.instagram }]
      : []),
    ...emails.map((e) => ({ key: `e${e}`, kind: "email" as const, value: e })),
  ];

  const birthday = formatGuestBirthday({ day: d.day ?? null, month: d.month ?? null, year: d.year ?? null });
  const about = [
    ...(birthday && birthday !== "—" ? [{ label: "День рождения", value: birthday }] : []),
    ...(d.gender ? [{ label: "Пол", value: d.gender }] : []),
    ...(d.sociability ? [{ label: "Общительность", value: d.sociability }] : []),
    ...(d.personality?.length ? [{ label: "Тип личности", value: chips(d.personality) }] : []),
    ...(d.hobbies?.length ? [{ label: "Хобби", value: chips(d.hobbies) }] : []),
    ...(d.work ? [{ label: "Место работы", value: d.work }] : []),
    ...(d.alcohol ? [{ label: "Алкоголь", value: d.alcohol }] : []),
    ...(d.mobility ? [{ label: "Перемещения", value: d.mobility }] : []),
  ];
  const lastVisit = detail.lastVisit && detail.today ? lastVisitText(detail.lastVisit, detail.today) : null;

  const marks: ReactNode[] = [];
  if (d.regular) marks.push(<StatusBadge key="regular" tone="accent" icon={<Gem />}>Постоянный</StatusBadge>);
  // Face ID и «узнаём в лицо» — подробности гостя: без права на них не показываем (как было до блоков).
  if (detail.canDetails && d.faceId) marks.push(<StatusBadge key="face" tone="success" icon={<ScanFace />}>Face ID</StatusBadge>);
  else if (detail.canDetails && d.recognized) marks.push(<StatusBadge key="rec" tone="neutral" icon={<ScanFace />}>Узнаём в лицо</StatusBadge>);

  return (
    <div className="flex flex-col gap-5">
      {marks.length > 0 && <div className="flex flex-wrap gap-2">{marks}</div>}

      {detail.canDetails && (contacts.length > 0 || other || legacyChannels.length > 0) && (
        <DrawerSection title="Контакты">
          <DrawerSummary label="Контакты гостя">
            {contacts.map((c) => (
              <DrawerSummaryItem key={c.key} icon={ICON[c.kind]} label={CONTACT_LABEL[c.kind]} action={heart(c.kind)}>
                <span className={cn(c.kind === "phone" && "tabular-nums")}>{c.value}</span>
              </DrawerSummaryItem>
            ))}
            {legacyChannels.length > 0 && (
              <DrawerSummaryItem icon={<Heart />} label="Ещё отмечено">
                <span className="text-muted-foreground">{legacyChannels.join(", ")}</span>
              </DrawerSummaryItem>
            )}
            {other && (
              <DrawerSummaryItem icon={<StickyNote />} label="Прочее">
                <span className="whitespace-pre-wrap">{other}</span>
              </DrawerSummaryItem>
            )}
          </DrawerSummary>
        </DrawerSection>
      )}

      {detail.canDetails && (d.cars?.length ?? 0) > 0 && (
        <DrawerSection title="Автомобили">
          <span className="flex flex-wrap gap-2">
            {d.cars!.map((c) => (
              <span key={c} className="inline-flex h-7 items-center gap-1.5 rounded-md bg-muted px-2.5 font-mono text-[13px] tracking-wide">
                <Car className="size-3.5 text-muted-foreground" aria-hidden />
                {c}
              </span>
            ))}
          </span>
        </DrawerSection>
      )}

      {((detail.canDetails && d.note) || about.length > 0) && (
        <DrawerSection title="О госте">
          {detail.canDetails && d.note && (
            <blockquote className="flex items-start gap-2.5 rounded-lg border bg-muted/40 px-3 py-2.5 text-sm">
              <Quote className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 whitespace-pre-wrap break-words">{d.note}</span>
            </blockquote>
          )}
          <Rows rows={detail.canDetails ? about : about.filter((r) => r.label === "День рождения")} />
        </DrawerSection>
      )}

      {(lastVisit || detail.usualTime) && (
        <DrawerSection title="Визиты">
          <DrawerSummary label="Визиты гостя">
            {lastVisit && <DrawerSummaryItem icon={<CalendarClock />} label="Последний визит">{lastVisit}</DrawerSummaryItem>}
            {detail.canDetails && detail.usualTime && (
              <DrawerSummaryItem icon={<Clock />} label="Обычно бывает">
                {detail.usualTime.replace(/^обычно /, "")}
              </DrawerSummaryItem>
            )}
          </DrawerSummary>
        </DrawerSection>
      )}

      {detail.canDetails && ((detail.friends?.length ?? 0) > 0 || detail.canManage) && (
        <DrawerSection title="Знакомые" description="Кого из гостей можно подсадить друг к другу при полной посадке">
          <GuestFriendsEditor
            guestId={detail.id}
            friends={detail.friends ?? []}
            canManage={detail.canManage && !detail.archived}
            onAdd={onAddFriend}
            onRemove={onRemoveFriend}
            find={findGuests}
          />
        </DrawerSection>
      )}

      {detail.canDetails && ((detail.notes?.length ?? 0) > 0 || detail.canNote) && (
        <DrawerSection title="Заметки сотрудников">
          {detail.canNote && !detail.archived && <GuestNoteComposer onSubmit={onAddNote} />}
          <GuestNotesFeed notes={detail.notes ?? []} onDelete={onDeleteNote} />
        </DrawerSection>
      )}

      {detail.canDetails && (d.benefits?.length ?? 0) > 0 && (
        <DrawerSection title="Исключения из правил">{chips(d.benefits)}</DrawerSection>
      )}

      {!detail.canDetails && (
        <p className="text-sm text-muted-foreground">Контакты и анкета доступны с правом просмотра подробностей гостей.</p>
      )}
      {d.issues?.map((i) => <p key={i} className="text-sm text-muted-foreground">{i}</p>)}
      {d.sourceMissing && (
        <p className="text-sm text-muted-foreground">Гостя нет в текущем полном списке Quick Resto. Карточка сохранена.</p>
      )}
      {marks.length === 0 && contacts.length === 0 && !other && !(d.cars?.length) && about.length === 0 && !lastVisit && !d.note &&
        !detail.usualTime && !(detail.friends?.length) && !(detail.notes?.length) && !detail.canManage && !detail.canNote && (
        <p className="text-sm text-muted-foreground">О госте пока ничего не записано.</p>
      )}
    </div>
  );
}
