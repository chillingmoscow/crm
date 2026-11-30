"use client";
import type { ReactNode } from "react";
import { ChefHat, Lock, type LucideIcon } from "lucide-react";
import { ProfileSection } from "@/components/shared/profile-section";
import { EmptyState } from "@/components/ui/empty-state";
import { NOTION_PREF_KEYS } from "@/lib/guests/types";
import type { GuestVisitSummary, GuestVisits } from "@/lib/guests/visits";

/**
 * Вкладка «Предпочтения»: что гость любит заказывать. Сейчас — то, что уже
 * собирается из резервов (кальян, приставка и VIP, пожелания). Любимые позиции
 * и категории дадут чеки Quick Resto, миксы и крепость — Telegram-бот; пока их
 * нет, на их месте — тихая плашка «появится», а не пустые поля. Над ними — то, что
 * перенесли со страниц прежней базы в Notion (только чтение; блока нет, если пусто).
 */

function Chips({ items }: { items: string[] }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((x) => (
        <span key={x} className="inline-flex h-7 items-center rounded-md bg-muted px-2.5 text-[13px]">
          {x}
        </span>
      ))}
    </div>
  );
}

/** Источник, которого ещё нет: значок и одна строка, без пустых полей. */
function Upcoming({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-dashed px-4 py-3 text-[13px] text-muted-foreground">
      <Icon className="size-4 shrink-0" aria-hidden />
      <span>{children}</span>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-2 sm:grid-cols-[180px_minmax(0,1fr)] sm:items-baseline">
      <span className="text-sm text-muted-foreground">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function GuestPreferencesTab({
  canDetails,
  notionPrefs,
  visits,
  summary,
}: {
  canDetails: boolean;
  notionPrefs?: Record<string, string[]>;
  visits: GuestVisits | null;
  summary: GuestVisitSummary | null;
}) {
  if (!canDetails)
    return (
      <EmptyState
        icon={Lock}
        title="Предпочтения скрыты"
        description="Предпочтения гостя видны с правом просмотра подробностей гостей"
      />
    );
  const fromVisits = visits?.canView ? summary : null;
  const table = fromVisits
    ? [
        ...(fromVisits.wantsConsole ? [fromVisits.wantsConsole === "ps5" ? "PlayStation 5" : "PlayStation 4"] : []),
        ...(fromVisits.wantsVip ? ["VIP-стол"] : []),
      ]
    : [];
  const fromNotion = NOTION_PREF_KEYS.flatMap((k) => (notionPrefs?.[k]?.length ? [[k, notionPrefs[k]] as const] : []));
  return (
    <div className="flex flex-col gap-5">
      {fromNotion.length > 0 && (
        <ProfileSection title="Из Notion" description="Что записали о госте в прежней базе">
          <div className="flex flex-col gap-4">
            {fromNotion.map(([label, items]) => (
              <Row key={label} label={label}>
                <Chips items={items} />
              </Row>
            ))}
          </div>
        </ProfileSection>
      )}

      <ProfileSection title="Кухня и бар" description="Любимые позиции и категории по чекам гостя">
        <Upcoming icon={ChefHat}>Появится, когда подключим чеки Quick Resto</Upcoming>
      </ProfileSection>

      <ProfileSection title="Кальян" description="Миксы из резервов; крепость и любимые миксы добавит Telegram-бот">
        <div className="flex flex-col gap-4">
          {fromVisits ? (
            fromVisits.hookahMixes.length > 0 ? (
              <Row label="Заказывали к приходу">
                <Chips items={fromVisits.hookahMixes} />
              </Row>
            ) : (
              <p className="text-sm text-muted-foreground">Кальян к приходу в резервах пока не заказывали</p>
            )
          ) : (
            <p className="text-sm text-muted-foreground">Миксы из резервов видны тем, у кого есть доступ к «Резервам»</p>
          )}
        </div>
      </ProfileSection>

      {fromVisits && (
        <ProfileSection title="Стол" description="Что гость просит при резерве">
          <div className="flex flex-col gap-4">
            {table.length > 0 && (
              <Row label="Пожелания к столу">
                <Chips items={table} />
              </Row>
            )}
            {fromVisits.wishes.length > 0 && (
              <Row label="Просили в резервах">
                <ul className="flex flex-col gap-1.5 text-sm">
                  {fromVisits.wishes.map((w) => (
                    <li key={w}>«{w}»</li>
                  ))}
                </ul>
              </Row>
            )}
            {table.length === 0 && fromVisits.wishes.length === 0 && (
              <p className="text-sm text-muted-foreground">Особых пожеланий в резервах пока не было</p>
            )}
          </div>
        </ProfileSection>
      )}
    </div>
  );
}
