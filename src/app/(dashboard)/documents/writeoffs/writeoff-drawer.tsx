"use client";
import { useEffect, useState } from "react";
import {
  ExternalLink,
  FileText,
  UserRound,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { EditDrawer } from "@/components/ui/edit-drawer";
import {
  DrawerAvatar,
  DrawerSection,
  DrawerStatus,
  DrawerSummary,
  DrawerSummaryItem,
  DrawerSummaryTotal,
  DrawerTimeline,
  DrawerTimelineItem,
} from "@/components/ui/drawer-blocks";
import { Money, formatRub } from "@/components/shared/money";
import { formatDayMonth } from "@/lib/format/date";
import { personalConsumptionPlan } from "@/lib/stock/writeoffs";
import { lineAmounts, writeoffNumber, type JournalRow } from "@/lib/stock/writeoff-acts";
import type { WriteoffPoolAssignment } from "@/lib/stock/writeoff-pools";
import { PoolSection, useWriteoffPoolForm } from "./pool-section";
import {
  loadWriteoffHistory,
  type WriteoffData,
  type WriteoffHistory,
} from "./actions";
import { unwrapAction } from "@/lib/actions/result";
import {
  writeoffQuantity,
  writeoffStamp,
  writeoffStatusTone,
} from "./writeoff-format";

const events: Record<string, string> = {
  imported: "Получен из Quick Resto",
  updated: "Обновлён из Quick Resto",
  source_removed: "Больше не найден в источнике",
  source_restored: "Снова найден в источнике",
};

const warningClass =
  "rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm";

/** Панель просмотра акта списания или архивной записи (DS § «Боковая панель», тип Б). */
export function WriteoffDrawer({
  open = true,
  row,
  data,
  canAssign,
  onAssign,
  onOpenAct,
  onClose,
}: {
  /** Открыта ли панель. Её держат смонтированной, пока она уезжает (docs/motion.md). */
  open?: boolean;
  row: JournalRow;
  data: WriteoffData;
  canAssign: boolean;
  onAssign: (
    row: JournalRow,
    pool: WriteoffPoolAssignment["pool"] | null,
    key: string | null,
  ) => Promise<WriteoffPoolAssignment | null>;
  /** Карточка акта, оформленного в Sheerly: фото и отмена проведения. */
  onOpenAct: () => void;
  onClose: () => void;
}) {
  const [history, setHistory] = useState<WriteoffHistory[] | null>(null),
    [error, setError] = useState(false),
    [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    if (row.native)
      void loadWriteoffHistory(data.venueId, row.id)
        .then(unwrapAction)
        .then((h) => active && setHistory(h))
        .catch(() => active && setError(true));
    return () => {
      active = false;
    };
  }, [row.id, row.native, data.venueId, attempt]);
  const form = useWriteoffPoolForm(row, (pool, key) => onAssign(row, pool, key));
  const d = row.native?.payload,
    plan = d ? personalConsumptionPlan(d, data.rules?.personalFinance) : null;
  const sourceUrl =
    (d && data.providerOrigin
      ? `${data.providerOrigin}/#/warehouse.documents.discard?id=${d.id}&className=ru.edgex.quickresto.modules.warehouse.documents.discard.DiscardInvoice&tab=general`
      : null);
  const tz = data.timezone;
  const assignable = canAssign && !!row.native;
  const totalHint =
    row.total !== null
      ? undefined
      : d && !d.processed
        ? "Сумма появится, когда акт проведут в Quick Resto"
        : "Источник не передал сумму";

  // Вернуть можно только свой выбор: автоматический и так стоит.
  const canRevert = assignable && !!form.mark && !form.mark.auto && !form.changed;
  const footer =
    canRevert || sourceUrl || row.act || (assignable && form.changed) ? (
      <>
        {canRevert && (
          <Button
            variant="ghost"
            className="mr-auto"
            disabled={form.busy !== null}
            onClick={() => void form.clear()}
          >
            {form.busy === "clear" ? "Снимаем…" : d?.kind === "unknown" ? "Снять выбор" : "Вернуть автоматический выбор"}
          </Button>
        )}
        {row.act && !form.changed && (
          <Button variant="outline" onClick={onOpenAct}>
            Фото и проведение
          </Button>
        )}
        {sourceUrl && (
          <Button variant="outline" asChild>
            <a href={sourceUrl} target="_blank" rel="noreferrer">
              <ExternalLink className="mr-2 size-4" />
              Открыть в Quick Resto
            </a>
          </Button>
        )}
        {assignable && form.changed && (
          <Button
            className="min-w-32"
            disabled={!form.canSave}
            onClick={() => void form.save()}
          >
            {form.busy === "save" ? "Сохраняем…" : "Сохранить"}
          </Button>
        )}
      </>
    ) : undefined;
  // Одна запись «получен» — не история: дата остаётся строкой внизу панели.
  const changes = history?.length === 1 && history[0].action === "imported" ? [] : history;

  return (
    <EditDrawer
      open={open}
      title={`Акт ${writeoffNumber(row.name)}`}
      description={[
        formatDayMonth(row.date),
        row.store,
      ]
        .filter(Boolean)
        .join(" · ")}
      titleAccessory={
        <DrawerStatus label={row.status} tone={row.statusTone ?? writeoffStatusTone(row.status)} />
      }
      footer={footer}
      onOpenChange={(v) => !v && onClose()}
    >
      <DrawerSummary label="Данные акта">
        <DrawerSummaryTotal label="Сумма акта" hint={totalHint}>
          <Money value={row.total} fraction />
        </DrawerSummaryTotal>
        {row.act && (
          <DrawerSummaryItem
            icon={<DrawerAvatar name={row.act.author.name} src={row.act.author.avatarUrl} />}
            avatar
            label="Оформил"
          >
            {row.act.author.name}
          </DrawerSummaryItem>
        )}
        {row.operator && (
          <DrawerSummaryItem icon={<UserRound />} label="Сотрудник">
            {row.operator}
          </DrawerSummaryItem>
        )}
        {row.reason && row.reason !== "—" && (
          <DrawerSummaryItem icon={<FileText />} label="Причина">
            {row.reason}
          </DrawerSummaryItem>
        )}
      </DrawerSummary>
      {!!row.issues.length && (
        <div role="note" className={`${warningClass} space-y-1`}>
          {row.issues.map((i) => (
            <p key={i}>{i}</p>
          ))}
        </div>
      )}
      <PoolSection row={row} data={data} canAssign={canAssign} form={form} />
      {d?.kind === "personal" && (
        <DrawerSection title="Личное потребление">
          {plan?.eligible ? (
            <>
              <dl className="space-y-2 text-sm">
                <div className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">Приход</dt>
                  <dd>
                    <Money value={plan.amount} fraction />
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">Расход</dt>
                  <dd>
                    <Money value={plan.amount} fraction />
                  </dd>
                </div>
              </dl>
              <p className="text-xs text-muted-foreground">
                По прежнему правилу Adesk сумма каждой позиции округляется
                отдельно. Остаток счёта не меняется.
              </p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              {plan?.issues.join(". ")}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            Это расчёт для сверки. Денежные операции из этой карточки пока не
            создаются.
          </p>
        </DrawerSection>
      )}
      {d && (
        <DrawerSection title={`Позиции · ${d.lines.length}`}>
          <ul className="divide-y">
            {lineAmounts(d.total, d.lines).map((l) => (
              <li key={l.id} className="flex justify-between gap-4 py-3 text-sm first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <p className="break-words font-medium">{l.name}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {[
                      l.quantity === null
                        ? "Количество не указано"
                        : `${writeoffQuantity(l.quantity)} ${l.unit ?? ""}`.trim(),
                      l.categories[0],
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <Money value={l.amount} fraction className="shrink-0" />
              </li>
            ))}
          </ul>
        </DrawerSection>
      )}
      {(error || (changes && changes.length > 0)) && (
      <DrawerSection title="История изменений">
        {error ? (
          <div
            role="alert"
            className="flex flex-col gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm sm:flex-row sm:items-center sm:justify-between"
          >
            <p>Не удалось загрузить историю</p>
            <Button
              variant="outline"
              size="sm"
              className="shrink-0"
              onClick={() => {
                setError(false);
                setHistory(null);
                setAttempt((n) => n + 1);
              }}
            >
              Повторить
            </Button>
          </div>
        ) : (
          <DrawerTimeline>
            {(changes ?? []).map((h, index) => (
              <DrawerTimelineItem
                key={h.id}
                last={index === (changes ?? []).length - 1}
                avatar={<DrawerAvatar name={h.actor_name ?? ""} />}
                title={events[h.action] ?? "Изменение"}
                meta={[h.actor_name, writeoffStamp(h.created_at, tz)]
                  .filter(Boolean)
                  .join(" · ")}
              >
                {h.before_payload && h.after_payload && h.before_payload.total !== h.after_payload.total && (
                  <p className="tabular-nums">
                    Сумма: {formatRub(h.before_payload.total, { fraction: true })} →{" "}
                    {formatRub(h.after_payload.total, { fraction: true })}
                  </p>
                )}
              </DrawerTimelineItem>
            ))}
          </DrawerTimeline>
        )}
      </DrawerSection>
      )}
      {row.native && (
        <p className="text-xs text-muted-foreground">
          Данные Quick Resto на {writeoffStamp(row.native.captured_at, tz)}
        </p>
      )}
    </EditDrawer>
  );
}
