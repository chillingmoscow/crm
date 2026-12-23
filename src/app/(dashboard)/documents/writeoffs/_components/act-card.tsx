"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, ArrowLeftRight, CalendarClock, Hash, MessageSquare, Tag } from "lucide-react";

import { EditDrawer } from "@/components/ui/edit-drawer";
import {
  DrawerAvatar,
  DrawerSection,
  DrawerStatus,
  DrawerSummary,
  DrawerSummaryItem,
} from "@/components/ui/drawer-blocks";
import { Skeleton } from "@/components/ui/skeleton";
import { PhotoButton, PhotoViewer, type ViewedPhoto } from "@/components/shared/stock-acts/product-photo";
import { isUnsent, useActActions } from "@/components/shared/stock-acts/act-actions";
import { toastPosted } from "@/components/shared/stock-acts/posted-toast";
import { unwrapAction } from "@/lib/actions/result";
import { formatDayMonthTime } from "@/lib/format/date";
import { docNumber } from "@/lib/format/number";
import { formatInventoryQuantity } from "@/lib/format/amount";
import { actKindLabel, actStatusView, formatComponentQuantity } from "@/lib/stock/acts/form";
import type { StockActCard } from "@/lib/stock/acts/card";
import { formatSmall, isActInProgress } from "@/lib/stock/acts/processing";
import type { PayerPool } from "@/lib/stock/acts/ports";
import type { WithdrawMove, WithdrawResult } from "@/lib/stock/acts/withdraw";
import { cn } from "@/lib/utils";
import { loadStockActStock, type StockActStock } from "../acts-actions";
import type { WriteoffPoolTargets } from "../actions";
import { PayerFields, poolNames } from "../pool-section";

const warningClass = "rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm";

type StockState = { kind: "loading" } | { kind: "error"; message: string } | StockActStock;

/**
 * Что строка снимет со склада: сам товар — одной строкой; блюдо, которое Quick Resto списывает
 * по техкарте, — его продуктами. Мелкий расход продуктов — до 5 знаков, как в приготовлении.
 */
function LineStock({
  result,
  unitName,
  small,
}: {
  result: WithdrawResult;
  unitName: string | null;
  /** Переработка: в граммах. */
  small: boolean;
}) {
  const muted = "text-[13px] text-muted-foreground";
  if (result.kind === "none") return <p className={muted}>Со склада не списывается: так настроено в Quick Resto</p>;
  if (result.kind === "noCard")
    return <p className={muted}>Техкарта в Quick Resto пустая: продукты не спишутся</p>;
  if (result.kind === "unknown") return <p className={muted}>Не удалось узнать, что спишется со склада</p>;

  const tone = (m: WithdrawMove) =>
    m.after !== null && m.after < 0 ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground";
  const amount = (m: WithdrawMove, value: number) =>
    m.own ? (small ? formatSmall(value, unitName) : formatInventoryQuantity(value, unitName)) : formatComponentQuantity(value, m.unitName);
  const level = (m: WithdrawMove) =>
    m.before === null || m.after === null ? null : (
      <>
        {amount(m, m.before)} → станет {amount(m, m.after)}
      </>
    );

  if (result.moves.every((m) => m.own))
    return result.moves.map((m) => {
      const text = level(m);
      return (
        text && (
          <p key="own" className={cn("text-[13px] tabular-nums", tone(m))}>
            На складе {text}
          </p>
        )
      );
    });
  return (
    <div className="pt-1.5">
      <p className="text-xs font-medium text-muted-foreground">
        {result.moves.some((m) => m.own) ? "Спишутся готовые, остальное — по техкарте" : "Спишется по техкарте"}
      </p>
      <ul className="mt-1 space-y-1.5 border-l pl-3">
        {result.moves.map((m, i) => {
          const text = level(m);
          return (
            <li key={`${m.name}:${i}`} className="text-[13px] tabular-nums">
              <p className="break-words">
                {m.own ? "Готовые" : m.name} — {amount(m, m.quantity)}
              </p>
              {text && <p className={tone(m)}>На складе {text}</p>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Подпись плательщика: «Один сотрудник: Анна Петрова», «Вся команда». */
function payerLabel(payer: { pool: PayerPool; key: string | null }, targets: WriteoffPoolTargets): string {
  const name =
    payer.pool === "department"
      ? targets.departments.find((d) => d.id === payer.key)?.name
      : payer.pool === "personal"
        ? targets.employees.find((e) => e.id === payer.key)?.name
        : undefined;
  return name ? `${poolNames[payer.pool]}: ${name}` : poolNames[payer.pool];
}

/**
 * Карточка акта из Sheerly для ответственного (DS § «Боковая панель», тип Б): позиции с фото
 * каталога и сотрудника, остатки «на складе → станет» из черновиков Quick Resto, «Кто платит»
 * (у списания, только с правом разносить). Действия — в подвале; после каждого —
 * `onChanged`: очередь перечитывается серверным действием.
 */
export function ActCard({
  open,
  card,
  targets,
  canAssign,
  canPost = true,
  own = false,
  timezone,
  onClose,
  onEdit,
  onChanged,
}: {
  open: boolean;
  card: StockActCard;
  targets: WriteoffPoolTargets;
  canAssign: boolean;
  /** Проводит ли смотрящий акты. Автор без этого права может изменить или удалить свой акт. */
  canPost?: boolean;
  /** Акт оформил сам смотрящий: вместо «Отклонить» — «Удалить». */
  own?: boolean;
  timezone: string;
  onClose: () => void;
  onEdit: (card: StockActCard) => void;
  onChanged: () => Promise<unknown> | void;
}) {
  // Переработка отправляется и проводится сама: пока это идёт, делать с ней нечего.
  const inProgress = isActInProgress(card);
  const view = actStatusView(card.status, inProgress);
  const isWriteoff = card.kind === "writeoff";
  const isCooking = card.kind === "cooking";
  const isProcessing = card.kind === "processing";
  const unsent = isUnsent(card.status) && !inProgress;
  const posted = card.status === "posted";
  const posting = card.status === "posting";
  const rejected = card.status === "rejected";

  // Остатки — только у непроведённого акта, уже отправленного в Quick Resto.
  const [stock, setStock] = useState<StockState>({ kind: "loading" });
  const [stockAttempt, setStockAttempt] = useState(0);
  useEffect(() => {
    if (posted || rejected || inProgress || !canPost) return;
    let active = true;
    setStock({ kind: "loading" });
    loadStockActStock(card.id)
      .then(unwrapAction)
      .then((r) => active && setStock(r))
      .catch((e: unknown) =>
        active && setStock({ kind: "error", message: e instanceof Error ? e.message : "Остаток не загрузился" }),
      );
    return () => {
      active = false;
    };
  }, [card.id, card.revision, posted, rejected, inProgress, canPost, stockAttempt]);
  // Дату акта выбрали другую: показываем, когда его внесли на самом деле.
  const backdated = Math.abs(Date.parse(card.createdAt) - Date.parse(card.occurredAt)) > 60 * 60_000;
  const levels = new Map(stock.kind === "ready" ? stock.lines.map((l) => [l.lineId, l]) : []);
  const components = stock.kind === "ready" ? (stock.components ?? []) : [];
  // Один и тот же продукт может не хватить на несколько блюд — называем его один раз.
  const shortages = [
    ...new Set(
      (isCooking ? components : [...levels.values()].flatMap((l) => l.moves))
        .filter((m) => m.after !== null && m.after < 0)
        .map((m) => m.name),
    ),
  ];

  // «Кто платит»: выбор ответственного; без выбора — подсказка по причине.
  const hint = card.payerHint.pool ? { pool: card.payerHint.pool, key: card.payerHint.key } : null;
  const start = card.payer ?? hint;
  const [pool, setPool] = useState<PayerPool | "">(start?.pool ?? "");
  const [payerKey, setPayerKey] = useState(start?.key ?? "");
  const noKey = pool === "shared" || pool === "excluded";
  const complete = noKey || ((pool === "department" || pool === "personal") && !!payerKey);
  const suggested = !card.payer && !!hint && pool === hint.pool && (payerKey || null) === (hint.key ?? null);
  const hintText = suggested ? "Подставлено по причине" : undefined;
  const choosePayer = isWriteoff && canAssign && canPost && !posted && !rejected;

  const [viewer, setViewer] = useState<ViewedPhoto | null>(null);

  // Неотправленный акт провести нельзя: главная кнопка у него — «Отправить ещё раз».
  const blocker =
    choosePayer && pool && !complete
      ? pool === "department"
        ? "Выберите подразделение"
        : "Выберите сотрудника"
      : null;

  const changePayer =
    choosePayer && pool && complete && (pool !== card.payer?.pool || (payerKey || null) !== (card.payer?.key ?? null));
  const actions = useActActions({
    card,
    own,
    canPost,
    blocker,
    inProgress,
    payer: changePayer ? { pool, key: noKey ? null : payerKey } : null,
    onPosted: (r) => toastPosted(r, new Map(card.lines.map((l) => [l.name, l.unitName])), isProcessing),
    onResent: () => setStockAttempt((n) => n + 1),
    onClose,
    onEdit,
    onChanged,
  });
  const { busy } = actions;

  const author = card.author.name;
  return (
    <>
      <EditDrawer
        open={open}
        title={actKindLabel(card.kind)}
        description={[author, formatDayMonthTime(card.occurredAt, new Date(), timezone)].filter(Boolean).join(" · ")}
        titleAccessory={view ? <DrawerStatus label={view.label} tone={view.tone} /> : undefined}
        footer={actions.footer}
        onOpenChange={(v) => !v && !busy && onClose()}
      >
        <DrawerSummary label="Данные акта">
          <DrawerSummaryItem icon={<DrawerAvatar name={author} src={card.author.avatarUrl} />} avatar label="Оформил">
            {author}
          </DrawerSummaryItem>
          {card.processing?.fromStore && card.processing.toStore && (
            <DrawerSummaryItem icon={<ArrowLeftRight />} label={card.processing.name}>
              {card.processing.fromStore} → {card.processing.toStore}
            </DrawerSummaryItem>
          )}
          {card.qrNumbers.length > 0 && (
            <DrawerSummaryItem icon={<Hash />} label="Номер в Quick Resto">
              {card.qrNumbers.map(docNumber).join(", ")}
            </DrawerSummaryItem>
          )}
          {backdated && (
            <DrawerSummaryItem icon={<CalendarClock />} label="Внесён в Sheerly">
              {formatDayMonthTime(card.createdAt, new Date(), timezone)}
            </DrawerSummaryItem>
          )}
          {card.reason && (
            <DrawerSummaryItem icon={<Tag />} label="Причина">
              {card.reason}
            </DrawerSummaryItem>
          )}
          {card.comment && (
            <DrawerSummaryItem icon={<MessageSquare />} label="Комментарий">
              {card.comment}
            </DrawerSummaryItem>
          )}
        </DrawerSummary>

        {rejected && (
          <p role="note" className={warningClass}>
            Акт отклонён{card.rejectReason ? `: ${card.rejectReason}` : ""}. Если нужно, оформите новый
          </p>
        )}
        {inProgress && (
          <p role="status" className="rounded-lg border p-3 text-sm text-muted-foreground">
            Проводим акт в Quick Resto. Обычно это меньше минуты
          </p>
        )}
        {unsent && (
          <p role="note" className={warningClass}>
            Не отправлен в Quick Resto{card.lastError ? `: ${card.lastError}` : ""}. Отправим ещё раз автоматически.{" "}
            {card.autoPost ? "Проведётся он тоже сам" : "Провести акт можно после отправки"}
          </p>
        )}
        {posting && !inProgress && (
          <p role="note" className={warningClass}>
            Проведение не закончилось{card.lastError ? `: ${card.lastError}` : ""}. Проведите ещё раз — продолжим с
            того, что не провелось
          </p>
        )}
        {posted && card.lastError && (
          <p role="note" className={warningClass}>
            Отмена проведения не закончилась: {card.lastError}
          </p>
        )}
        {shortages.length > 0 && (
          <p role="note" className={cn(warningClass, "flex gap-2")}>
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden />
            <span>
              {isCooking
                ? "На складе меньше, чем нужно по техкарте:"
                : isProcessing
                  ? "На складе меньше, чем перекладываем:"
                  : "На складе меньше, чем списываем:"}{" "}
              {shortages.join(", ")}. Провести всё равно можно — остаток уйдёт в минус
            </span>
          </p>
        )}

        {card.processing && card.processing.results.length > 0 && (
          <DrawerSection title="Что получилось">
            <ul className="space-y-2">
              {card.processing.results.map((r) => (
                <li key={r.id} className="flex min-w-0 items-start justify-between gap-3 text-sm">
                  <span className="min-w-0 break-words">{r.name}</span>
                  <span className="shrink-0 font-medium tabular-nums">{formatSmall(r.quantity, r.unitName)}</span>
                </li>
              ))}
            </ul>
          </DrawerSection>
        )}

        <DrawerSection
          title={`${isCooking ? "Что получилось" : isProcessing ? "Что переложили" : "Позиции"} · ${card.lines.length}`}
        >
          <ul className="divide-y">
            {card.lines.map((line) => {
              const level = levels.get(line.id);
              return (
                <li key={line.id} className={cn("flex min-w-0 gap-3 first:pt-0 last:pb-0", isProcessing ? "py-2" : "py-3")}>
                  {(!isProcessing || line.catalogPhotoUrl) && (
                    <PhotoButton
                      url={line.catalogPhotoUrl}
                      fullUrl={line.catalogPhotoFullUrl}
                      name={line.name}
                      kind={line.productKind}
                      className="size-12"
                      onOpen={setViewer}
                    />
                  )}
                  <div className="min-w-0 flex-1 space-y-0.5">
                    {isProcessing ? (
                      // Табаков в акте десятки: количество справа, чтобы список был короче.
                      <p className="flex min-w-0 items-start justify-between gap-3 text-sm">
                        <span className="min-w-0 break-words">{line.name}</span>
                        <span className="shrink-0 tabular-nums">{formatSmall(line.quantity, line.unitName)}</span>
                      </p>
                    ) : (
                      <>
                        <p className="break-words text-sm font-medium">{line.name}</p>
                        <p className="text-[13px] text-muted-foreground">
                          {formatInventoryQuantity(line.quantity, line.unitName)}
                        </p>
                      </>
                    )}
                    {!posted &&
                      !inProgress &&
                      !isCooking &&
                      (stock.kind === "loading" ? (
                        <Skeleton className="h-4 w-40" />
                      ) : level ? (
                        <LineStock result={level} unitName={line.unitName} small={isProcessing} />
                      ) : null)}
                  </div>
                </li>
              );
            })}
          </ul>
          {!posted && !inProgress && (stock.kind === "error" || stock.kind === "unavailable") && (
            <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
              <span>
                Остаток не загрузился: {stock.kind === "error" ? stock.message : stock.reason}
              </span>
              <button
                type="button"
                className="text-[13px] text-brand hover:underline"
                onClick={() => setStockAttempt((n) => n + 1)}
              >
                Повторить
              </button>
            </p>
          )}
        </DrawerSection>

        {card.photos.length > 0 && (
          <DrawerSection title="Фото сотрудника">
            <div className="flex flex-wrap gap-2">
              {card.photos.map((p, i) => (
                <PhotoButton
                  key={p.fileId}
                  url={p.url}
                  name={`Фото ${i + 1}`}
                  label={`Открыть фото ${i + 1}`}
                  className="size-20"
                  onOpen={setViewer}
                />
              ))}
            </div>
          </DrawerSection>
        )}

        {isCooking && !posted && (stock.kind === "loading" || stock.kind === "ready") && (
          <DrawerSection title="Спишется по техкарте">
            {stock.kind === "loading" ? (
              // Раздел виден сразу, с заглушками строк: карточка не прыгает, когда состав придёт.
              <ul className="divide-y" aria-busy="true" aria-label="Состав загружается">
                {[0, 1].map((i) => (
                  <li key={i} className="flex flex-col gap-1.5 py-2 first:pt-0 last:pb-0">
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-4 w-48" />
                  </li>
                ))}
              </ul>
            ) : components.length === 0 ? (
              <p role="note" className={warningClass}>
                Состав не найден — проверьте техкарту в Quick Resto
              </p>
            ) : (
              <ul className="divide-y">
                {components.map((c, i) => (
                  <li key={`${c.name}:${i}`} className="flex min-w-0 flex-col gap-0.5 py-2 first:pt-0 last:pb-0">
                    <p className="break-words text-sm font-medium">{c.name}</p>
                    {c.before === null || c.after === null ? (
                      // Остаток Quick Resto не отдал: только расход.
                      <p className="text-[13px] tabular-nums text-muted-foreground">
                        Спишется {formatComponentQuantity(c.quantity, c.unitName)}
                      </p>
                    ) : (
                      <p
                        className={cn(
                          "text-[13px] tabular-nums",
                          c.after < 0 ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground",
                        )}
                      >
                        На складе {formatComponentQuantity(c.before, c.unitName)} → станет{" "}
                        {formatComponentQuantity(c.after, c.unitName)}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </DrawerSection>
        )}

        {isWriteoff && (choosePayer || card.payer) && (
          <DrawerSection title="Кто платит">
            {choosePayer ? (
              <PayerFields
                idPrefix="stock-act"
                targets={targets}
                pool={pool}
                payerKey={payerKey}
                keepKey={card.payer?.key ?? null}
                disabled={busy}
                hint={hintText}
                onPoolChange={(next) => {
                  setPool(next);
                  setPayerKey("");
                }}
                onKeyChange={setPayerKey}
              />
            ) : (
              <p className="break-words text-sm">
                {card.payer ? payerLabel(card.payer, targets) : null}
              </p>
            )}
            {choosePayer && !pool && (
              <p className="text-xs text-muted-foreground">
                Можно не выбирать: плательщик поставится сам по типу акта
              </p>
            )}
          </DrawerSection>
        )}
      </EditDrawer>

      {actions.dialogs}

      <PhotoViewer photo={viewer} onClose={() => setViewer(null)} />
    </>
  );
}
