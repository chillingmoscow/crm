"use client";
import { useState } from "react";
import { Star } from "lucide-react";
import { ProfileSection } from "@/components/shared/profile-section";
import { Button } from "@/components/ui/button";
import { formatDateCell } from "@/lib/format/date";
import { botTasteRows, type GuestBotMix, type GuestBotProfile } from "@/lib/guests/bot-profile";
import { cn } from "@/lib/utils";
import { Chips, Row } from "./pref-rows";

/** Сколько миксов видно сразу; остальные — по «Показать все». */
const MIXES_SHOWN = 5;

/** «10.12» из `YYYY-MM-DD`. */
function dayMonth(day: string): string {
  return `${day.slice(8, 10)}.${day.slice(5, 7)}`;
}

function Stars({ rating }: { rating: number }) {
  return (
    <span className="inline-flex items-center gap-0.5" role="img" aria-label={`Оценка ${rating} из 5`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <Star
          key={i}
          aria-hidden
          className={cn(
            "size-3.5",
            i <= rating ? "fill-amber-400 text-amber-400" : "text-muted-foreground/40",
          )}
        />
      ))}
    </span>
  );
}

function MixItem({ mix }: { mix: GuestBotMix }) {
  return (
    <li className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-sm font-medium">{mix.name}</span>
        <span className="text-[13px] tabular-nums text-muted-foreground">{formatDateCell(mix.servedAt)}</span>
        {mix.rating != null && <Stars rating={mix.rating} />}
      </div>
      {mix.review && <p className="text-sm">«{mix.review}»</p>}
      {mix.dislikes.length > 0 && (
        <p className="text-[13px] text-muted-foreground">Не понравилось: {mix.dislikes.join(", ")}</p>
      )}
    </li>
  );
}

/**
 * Блок «Из бота» во вкладке «Предпочтения»: что гость отметил о себе в Telegram-боте —
 * крепость, любит / не любит, «Хочет попробовать», «Не моё», поданные миксы с оценками (новые
 * сверху) и избранное. Пустые строки не показываются; снимка нет — блока нет. Данные бота —
 * с правом на подробности гостя (база без права их не отдаёт).
 */
export function GuestBotBlock({ bot, error }: { bot: GuestBotProfile | null; error: string | null }) {
  const [allMixes, setAllMixes] = useState(false);
  if (error)
    return (
      <ProfileSection title="Из бота" description="Что гость отметил в Telegram-боте">
        <p className="text-sm text-muted-foreground">Не удалось загрузить предпочтения из бота. Обновите страницу</p>
      </ProfileSection>
    );
  if (!bot) return null;
  const rows = botTasteRows(bot.taste);
  const mixes = allMixes ? bot.mixes : bot.mixes.slice(0, MIXES_SHOWN);
  const empty = rows.length === 0 && bot.mixes.length === 0 && bot.favorites.length === 0;
  return (
    <ProfileSection
      title="Из бота"
      description={`Что гость отметил в Telegram-боте${bot.changedAt ? `, обновлено ${dayMonth(bot.changedAt)}` : ""}`}
    >
      {empty ? (
        <p className="text-sm text-muted-foreground">Гость пока ничего не отметил в боте</p>
      ) : (
        <div className="flex flex-col gap-4">
          {rows.map((row) => (
            <Row key={row.label} label={row.label}>
              {row.label === "Крепость" ? <span className="text-sm tabular-nums">{row.items[0]}</span> : <Chips items={row.items} />}
            </Row>
          ))}
          {bot.mixes.length > 0 && (
            <Row label="Миксы">
              <div className="flex flex-col items-start gap-3">
                <ul className="flex flex-col gap-3">
                  {mixes.map((m, i) => (
                    <MixItem key={`${m.servedAt}-${m.name}-${i}`} mix={m} />
                  ))}
                </ul>
                {bot.mixes.length > MIXES_SHOWN && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="-ml-2 text-muted-foreground"
                    onClick={() => setAllMixes((v) => !v)}
                  >
                    {allMixes ? "Свернуть" : `Показать все ${bot.mixes.length}`}
                  </Button>
                )}
              </div>
            </Row>
          )}
          {bot.favorites.length > 0 && (
            <Row label="Избранное">
              <Chips items={[...new Set(bot.favorites.map((f) => f.name))]} />
            </Row>
          )}
        </div>
      )}
    </ProfileSection>
  );
}
