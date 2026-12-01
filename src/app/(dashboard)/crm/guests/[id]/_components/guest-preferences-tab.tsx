"use client";
import { useState, type ReactNode } from "react";
import { Lock, Trash2, X } from "lucide-react";
import { ProfileSection } from "@/components/shared/profile-section";
import { useConfirm } from "@/components/shared/confirm-dialog";
import { Button } from "@/components/ui/button";
import { formatRub } from "@/components/shared/money";
import { pluralRu } from "@/lib/format/plural";
import { NOTION_PREF_KEYS } from "@/lib/guests/types";
import {
  portraitCheckTrend,
  portraitHiddenNotionKeys,
  portraitShareText,
  portraitTableText,
  portraitUsualTime,
  portraitVisitTrend,
  type GuestPortrait,
} from "@/lib/guests/portrait";
import type { GuestVisitSummary, GuestVisits } from "@/lib/guests/visits";

/**
 * Вкладка «Предпочтения»: что гость любит заказывать и во что играет. «Игры» —
 * поля анкеты (правка через общую форму и полосу «Сохранить»). «Привычки» — портрет
 * по чекам Quick Resto и резервам (что обычно заказывает, какие категории любит, когда
 * приходит, за какими столами сидит); его видит каждый, кто видит гостя, суммы — с правом
 * на подробности. Ниже — то, что собирается из резервов (кальян, приставка и VIP,
 * пожелания); миксы и крепость добавит Telegram-бот. Отметки «Из Notion» — временные, со
 * страниц прежней базы: только чтение, но устаревшее значение или строку можно убрать
 * (с правом менять гостей; блока нет, если пусто). «Любимые зоны» из Notion скрываются,
 * как только в портрете есть столы, «Время посещения» — как только есть «Обычно приходит»
 * (решение R3).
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

/**
 * Портрет: строка — только если в ней есть что показать. Стол и время прихода ещё
 * дочитываются из Quick Resto, поэтому без них строк просто нет (без «нет данных»).
 * Визитов с чеками за год нет — вместо позиций одна тихая строка.
 */
function PortraitSection({
  portrait,
  error,
  canDetails,
  visits12m,
}: {
  portrait: GuestPortrait | null;
  error: string | null;
  canDetails: boolean;
  /** Визитов за 12 месяцев из метрик гостя (все источники, как статус); нет — из портрета. */
  visits12m: number | null;
}) {
  const quiet = (t: string) => <p className="text-sm text-muted-foreground">{t}</p>;
  let body: ReactNode;
  if (error || !portrait) body = quiet("Не удалось загрузить привычки гостя. Обновите страницу");
  else {
    const usual = portraitUsualTime(portrait);
    const year = visits12m ?? portrait.visits12m;
    const tastes = portrait.items.length > 0 || portrait.loves.length > 0;
    const m = portrait.metrics;
    // Тренды — по метрикам гостя: визиты — правило «Ходит реже» заведения, чек — ±20% к году.
    const visitTrend = portraitVisitTrend(m);
    const checkTrend = canDetails ? portraitCheckTrend(m) : null;
    // Тренд — словами (на телефоне подсказки нет), числа — в подсказке.
    const trendMark = (text: string, tip: string, arrow?: string) => (
      <span className="text-[13px] text-muted-foreground" data-tip={tip}>
        {arrow && <span aria-hidden>{arrow} </span>}
        {text}
      </span>
    );
    // Средний чек и база его стрелки — из одного источника (метрики гостя); нет — из портрета.
    const avgCheck = m?.avgCheck12m ?? portrait.avgCheck12m;
    const rows = [
      ...(portrait.items.length > 0
        ? [
            <Row key="items" label="Обычно заказывает">
              <ul className="flex flex-col gap-1.5 text-sm">
                {portrait.items.map((i) => (
                  <li key={i.name} className="flex flex-wrap items-baseline gap-x-2">
                    <span>{i.name}</span>
                    <span className="text-[13px] text-muted-foreground">{portraitShareText(i.share)}</span>
                  </li>
                ))}
              </ul>
            </Row>,
          ]
        : []),
      ...(portrait.loves.length > 0
        ? [
            <Row key="loves" label="Любит">
              <Chips items={portrait.loves.map((l) => l.name)} />
            </Row>,
          ]
        : []),
      // Чеков за год нет — так и пишем; чеки есть, а позиций нет (всё «не считать заказом» или
      // позиции без названия в номенклатуре) — набираются.
      ...(!tastes
        ? [
            <div key="no-tastes">
              {quiet(portrait.checks12m > 0 ? "Позиции по чекам пока не набрались" : "Пока нет визитов с чеками за год")}
            </div>,
          ]
        : []),
      ...(usual
        ? [
            <Row key="usual" label="Обычно приходит">
              <span className="text-sm">{usual.replace(/^обычно /, "")}</span>
            </Row>,
          ]
        : []),
      ...(portrait.tables.length > 0
        ? [
            <Row key="tables" label="Любимые столы">
              <Chips items={portrait.tables.map(portraitTableText)} />
            </Row>,
          ]
        : []),
      ...(year > 0
        ? [
            <Row key="year" label="Визитов за год">
              <span className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-sm tabular-nums">{year}</span>
                {visitTrend &&
                  m &&
                  trendMark(
                    visitTrend === "less" ? "реже, чем раньше" : "чаще, чем раньше",
                    `За последние ${m.trendDays} ${pluralRu(m.trendDays, "день", "дня", "дней")}: ${m.visits90d ?? 0}, за предыдущие ${m.trendDays}: ${m.visitsPrev90d ?? 0}`,
                  )}
              </span>
            </Row>,
          ]
        : []),
      ...(canDetails && avgCheck != null
        ? [
            <Row key="check" label="Средний чек">
              <span className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-sm tabular-nums">{formatRub(avgCheck)}</span>
                {checkTrend &&
                  m?.avgCheck90d != null &&
                  trendMark(
                    checkTrend === "up" ? "выше годового" : "ниже годового",
                    `За 90 дней: ${formatRub(m.avgCheck90d)}`,
                    checkTrend === "up" ? "↑" : "↓",
                  )}
              </span>
            </Row>,
          ]
        : []),
    ];
    body = <div className="flex flex-col gap-4">{rows}</div>;
  }
  return (
    <ProfileSection title="Привычки" description="По чекам и резервам этого заведения">
      {body}
    </ProfileSection>
  );
}

/** Значение «Из Notion» с крестиком «убрать» (с правом менять гостей). */
function NotionChip({ value, onRemove, busy }: { value: string; onRemove?: () => void; busy: boolean }) {
  if (!onRemove)
    return <span className="inline-flex h-7 items-center rounded-md bg-muted px-2.5 text-[13px]">{value}</span>;
  return (
    <span className="inline-flex h-7 items-center gap-0.5 rounded-md bg-muted pl-2.5 pr-1 text-[13px]">
      {value}
      <button
        type="button"
        aria-label={`Убрать отметку: ${value}`}
        data-tip="Убрать"
        disabled={busy}
        onClick={onRemove}
        className="flex size-5 items-center justify-center rounded text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        <X className="size-3.5" />
      </button>
    </span>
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
  portrait,
  portraitError,
  visits12m,
  gamesForm,
  boardGames,
  consoleGames,
  onRemoveNotion,
}: {
  canDetails: boolean;
  notionPrefs?: Record<string, string[]>;
  visits: GuestVisits | null;
  summary: GuestVisitSummary | null;
  portrait: GuestPortrait | null;
  portraitError: string | null;
  /** Визитов за 12 месяцев из метрик гостя; null — не посчитан. */
  visits12m: number | null;
  /** Раздел «Игры» общей формы гостя — с правом менять живого гостя; иначе игры видны чипами. */
  gamesForm: ReactNode | null;
  boardGames?: string[];
  consoleGames?: string[];
  /** Убрать значение (`value`) или всю строку (`null`) «Из Notion»; без права менять — не задано. */
  onRemoveNotion?: (key: string, value: string | null) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const { confirm, dialog } = useConfirm();
  const habits = (
    <PortraitSection portrait={portrait} error={portraitError} canDetails={canDetails} visits12m={visits12m} />
  );
  // Привычки — факты визитов, их видит каждый, кто видит гостя; остальное — с правом на подробности.
  if (!canDetails)
    return (
      <div className="flex flex-col gap-5">
        {habits}
        <p className="flex items-center gap-2 px-1 text-[13px] text-muted-foreground">
          <Lock className="size-3.5 shrink-0" aria-hidden />
          Игры, кальян и пожелания к столу видны с правом просмотра подробностей гостей
        </p>
      </div>
    );
  const fromVisits = visits?.canView ? summary : null;
  const table = fromVisits
    ? [
        ...(fromVisits.wantsConsole ? [fromVisits.wantsConsole === "ps5" ? "PlayStation 5" : "PlayStation 4"] : []),
        ...(fromVisits.wantsVip ? ["VIP-стол"] : []),
      ]
    : [];
  const hidden = portraitHiddenNotionKeys(portraitError ? null : portrait);
  const fromNotion = NOTION_PREF_KEYS.flatMap((k) =>
    notionPrefs?.[k]?.length && !hidden.includes(k) ? [[k, notionPrefs[k]] as const] : [],
  );
  const remove = onRemoveNotion
    ? async (key: string, value: string | null) => {
        setBusy(true);
        try {
          await onRemoveNotion(key, value);
        } finally {
          setBusy(false);
        }
      }
    : null;
  async function removeRow(key: string, items: readonly string[]) {
    if (!remove) return;
    const ok = await confirm({
      title: `Убрать «${key}» из отметок Notion?`,
      description: `Уберутся все значения: ${items.join(", ")}. Вернуть их будет нельзя`,
      confirmLabel: "Убрать",
      tone: "destructive",
      icon: Trash2,
    });
    if (ok) await remove(key, null);
  }
  const games = [
    ["Настольные игры", boardGames ?? []],
    ["Игры PlayStation", consoleGames ?? []],
  ] as const;
  return (
    <div className="flex flex-col gap-5">
      {/* Привычки — сверху (спецификация, «Где ещё показывается»). */}
      {habits}

      {gamesForm ?? (
        <ProfileSection title="Игры" description="Во что гость играет">
          <div className="flex flex-col gap-4">
            {games.some(([, items]) => items.length > 0) ? (
              games.map(([label, items]) => (
                <Row key={label} label={label}>
                  {items.length > 0 ? <Chips items={[...items]} /> : <span className="text-sm text-muted-foreground">Не указано</span>}
                </Row>
              ))
            ) : (
              <p className="text-sm text-muted-foreground">Игры гостя пока не указаны</p>
            )}
          </div>
        </ProfileSection>
      )}

      {fromNotion.length > 0 && (
        <ProfileSection
          title="Из Notion"
          description="Что записали о госте в прежней базе. Отметки временные: зоны и время посещения скрываются, когда появятся по чекам; кальянные предпочтения придут из Telegram-бота"
        >
          <div className="flex flex-col gap-4">
            {fromNotion.map(([label, items]) => (
              <Row key={label} label={label}>
                <div className="flex flex-wrap items-center gap-1.5">
                  {items.map((x) => (
                    <NotionChip key={x} value={x} busy={busy} onRemove={remove ? () => void remove(label, x) : undefined} />
                  ))}
                  {remove && items.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-7 text-muted-foreground hover:text-foreground"
                      aria-label={`Убрать строку «${label}»`}
                      data-tip="Убрать строку"
                      disabled={busy}
                      onClick={() => void removeRow(label, items)}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  )}
                </div>
              </Row>
            ))}
          </div>
        </ProfileSection>
      )}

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
      {dialog}
    </div>
  );
}
