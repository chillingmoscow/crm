"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarClock, CalendarDays, FileCheck2, Hash, MessageSquare, UserRound } from "lucide-react";
import { toast } from "sonner";

import { hasActActions, isUnsent, useActActions } from "@/components/shared/stock-acts/act-actions";
import { PhotoButton, PhotoViewer, type ViewedPhoto } from "@/components/shared/stock-acts/product-photo";
import { Button } from "@/components/ui/button";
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
import { EditDrawer } from "@/components/ui/edit-drawer";
import { Skeleton } from "@/components/ui/skeleton";
import { actionErrorMessage, unwrapAction } from "@/lib/actions/result";
import { formatInventoryQuantity } from "@/lib/format/amount";
import { formatDateCell, formatDayMonth, formatDayMonthTime } from "@/lib/format/date";
import { docNumber } from "@/lib/format/number";
import type { StockActCard } from "@/lib/stock/acts/card";
import { formatCents, supplyTotals, unitPriceText, vatLabel } from "@/lib/stock/acts/supply-money";
import { supplyStatusView } from "@/lib/stock/acts/words";
import { supplyNumber } from "@/lib/supplies/number";
import {
  supplyFieldNames,
  type SupplyDetail,
  type SupplyHistory,
  type SupplyRights,
  type SupplyRow,
} from "@/lib/supplies/types";
import { loadStockActCard } from "../../writeoffs/acts-actions";
import { loadSupply } from "../actions";
import { SupplyPaymentPanel } from "../payment-panel";
import { PAYMENT } from "./payment-badge";

const HISTORY_PAGE = 20;
const WARNING = "rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm";

const historyActions: Record<SupplyHistory["action"], string> = {
  created: "Накладная сохранена",
  updated: "Накладная изменилась в Quick Resto",
  missing: "Накладной нет в Quick Resto",
  returned: "Накладная снова есть в Quick Resto",
  payment_linked: "Расход связан с накладной",
  payment_updated: "Изменена сумма связи с расходом",
  payment_unlinked: "Связь с расходом убрана",
  payment_changed: "Связанный расход изменился",
};

function History({
  entries,
  timezone,
  money,
}: {
  entries: SupplyHistory[];
  timezone: string;
  money: (cents: number) => string;
}) {
  const when = (v: string) =>
    formatDayMonthTime(v, new Date(), timezone) ?? "—";
  const show = (key: string, value: unknown): string => {
    if (value == null || value === "") return "Не указано";
    if (typeof value === "boolean") return value ? "Да" : "Нет";
    if (key === "amountCents" && typeof value === "number") return money(value);
    if ((key === "invoiceAt" || key === "paidAt") && typeof value === "string")
      return when(value);
    if (
      (key === "invoiceDate" || key === "paidDate") &&
      typeof value === "string"
    )
      return formatDateCell(value) ?? value;
    return Array.isArray(value)
      ? value.join(" · ") || "Без замечаний"
      : String(value);
  };
  return (
    <DrawerTimeline>
      {entries.map((h, index) => {
        // Названия уже идентифицируют связанные объекты; технические id
        // остаются только в снимке.
        const changes = Object.keys(h.after_data ?? {}).filter(
          (key) =>
            ![
              "id",
              "version",
              "providerId",
              "storeId",
              "businessId",
              "accountId",
              "invoiceDate",
              "paidDate",
            ].includes(key) &&
            JSON.stringify(h.before_data?.[key]) !==
              JSON.stringify(h.after_data?.[key]),
        );
        return (
          <DrawerTimelineItem
            key={h.id}
            last={index === entries.length - 1}
            avatar={<DrawerAvatar name={h.actor_name} />}
            title={historyActions[h.action]}
            meta={`${h.actor_name} · ${when(h.created_at)}`}
          >
            {h.action === "updated" && changes.length > 0 && (
              <dl className="space-y-2">
                {changes.map((key) => (
                  <div key={key} className="text-xs">
                    <dt className="text-muted-foreground">
                      {supplyFieldNames[key] ?? "Данные накладной"}
                    </dt>
                    <dd className="mt-1 break-words">
                      <span className="text-muted-foreground line-through">
                        {show(key, h.before_data?.[key])}
                      </span>
                      <span aria-hidden> → </span>
                      {show(key, h.after_data?.[key])}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
            {h.action.startsWith("payment_") && (
              <p className="text-xs tabular-nums">
                {h.after_data?.publicId != null
                  ? `Расход ${docNumber(String(h.after_data.publicId))} · `
                  : ""}
                {h.action === "payment_changed" ? (
                  h.after_data?.unavailable ? (
                    "Расход недоступен в этом заведении"
                  ) : h.after_data?.cancelled ? (
                    "Расход отменён"
                  ) : (
                    "Данные расхода изменились"
                  )
                ) : (
                  <>
                    {h.before_data?.amountCents != null && (
                      <span className="text-muted-foreground line-through">
                        {money(Number(h.before_data.amountCents))}
                      </span>
                    )}
                    {h.before_data?.amountCents != null && (
                      <span aria-hidden> → </span>
                    )}
                    {money(Number(h.after_data?.amountCents ?? 0))}
                  </>
                )}
              </p>
            )}
            {h.reason ? (
              <p className="break-words text-xs text-muted-foreground">
                {h.reason}
              </p>
            ) : null}
          </DrawerTimelineItem>
        );
      })}
    </DrawerTimeline>
  );
}

function ReadValue({ label, children }: { label: string; children: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[13px] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words text-sm">{children}</dd>
    </div>
  );
}

/** Накладная, внесённая в Sheerly: предупреждения, позиции с суммами и фото. */
function ActSections({ act, onOpenPhoto }: { act: StockActCard; onOpenPhoto: (photo: ViewedPhoto) => void }) {
  const hold = act.supply?.hold === true;
  return (
    <>
      {act.status === "rejected" && (
        <p role="note" className={WARNING}>
          Накладная отклонена{act.rejectReason ? `: ${act.rejectReason}` : ""}. Если нужно, внесите новую
        </p>
      )}
      {isUnsent(act.status) && (
        <p role="note" className={WARNING}>
          Не отправлена в Quick Resto{act.lastError ? `: ${act.lastError}` : ""}.{" "}
          {hold
            ? "Сама она не отправится: проверьте накладную и отправьте ещё раз"
            : "Отправим ещё раз автоматически. Провести накладную можно после отправки"}
        </p>
      )}
      {act.status === "posting" && (
        <p role="note" className={WARNING}>
          Проведение не закончилось{act.lastError ? `: ${act.lastError}` : ""}. Проведите накладную ещё раз
        </p>
      )}
      {act.status === "posted" && act.lastError && (
        <p role="note" className={WARNING}>
          Отмена проведения не закончилась: {act.lastError}
        </p>
      )}
      {act.status === "pending" && act.lastError && (
        <p role="note" className={WARNING}>
          Провести не получилось: {act.lastError}
        </p>
      )}
      <DrawerSection title={`Позиции · ${act.lines.length}`}>
        <ul className="divide-y">
          {act.lines.map((line) => (
            <li key={line.id} className="flex min-w-0 gap-3 py-3 first:pt-0 last:pb-0">
              <PhotoButton
                url={line.catalogPhotoUrl}
                fullUrl={line.catalogPhotoFullUrl}
                name={line.name}
                kind={line.productKind}
                className="size-10 rounded-md"
                onOpen={onOpenPhoto}
              />
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="flex min-w-0 items-start justify-between gap-3 text-sm font-medium">
                  <span className="min-w-0 break-words">{line.name}</span>
                  <span className="shrink-0 tabular-nums">{formatCents(line.amountCents ?? 0)}</span>
                </p>
                <p className="flex min-w-0 items-start justify-between gap-3 text-[13px] tabular-nums text-muted-foreground">
                  <span className="min-w-0">
                    {[
                      formatInventoryQuantity(line.quantity, line.unitName),
                      unitPriceText(line.amountCents, line.quantity, line.unitName),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  {line.vatRate !== null && (
                    <span className="shrink-0">{line.vatRate === 0 ? vatLabel(0) : `НДС ${vatLabel(line.vatRate)}`}</span>
                  )}
                </p>
              </div>
            </li>
          ))}
        </ul>
      </DrawerSection>
      {act.photos.length > 0 && (
        <DrawerSection title="Фото">
          <div className="flex flex-wrap gap-2">
            {act.photos.map((p, i) => (
              <PhotoButton
                key={p.fileId}
                url={p.url}
                name={`Фото ${i + 1}`}
                label={`Открыть фото ${i + 1}`}
                className="size-20"
                onOpen={onOpenPhoto}
              />
            ))}
          </div>
        </DrawerSection>
      )}
    </>
  );
}

/** Подвал панели. Отдельно, потому что действия появляются вместе с карточкой акта, а панель открыта раньше. */
function ActFooter({ busyRef, ...props }: Parameters<typeof useActActions>[0] & { busyRef: { current: boolean } }) {
  const { busy, footer, dialogs } = useActActions(props);
  useEffect(() => {
    busyRef.current = busy;
  }, [busy, busyRef]);
  return (
    <>
      {footer}
      {dialogs}
    </>
  );
}

/**
 * Панель накладной (DS § «Боковая панель», тип Б). Собирается из двух частей: акт Sheerly (позиции,
 * фото, проведение) и копия Quick Resto (оплата, история). Любой из них может не быть: накладную
 * внесли в Quick Resto или она туда ещё не попала.
 */
export function SupplyPanel({
  open,
  row,
  venueId,
  timezone,
  rights,
  money,
  onClose,
  onEdit,
  onChanged,
}: {
  open: boolean;
  row: SupplyRow;
  venueId: string;
  timezone: string;
  rights: SupplyRights;
  /** Суммы — с округлением аккаунта; у накладной Sheerly — до копейки, как в бумаге. */
  money: (cents: number) => string;
  onClose: () => void;
  onEdit: (card: StockActCard) => void;
  onChanged: () => Promise<unknown> | void;
}) {
  const actId = row.act?.id ?? null;
  const { documentId } = row;
  const [act, setAct] = useState<StockActCard | null>(null);
  const [detail, setDetail] = useState<SupplyDetail | null>(null);
  const [historyMore, setHistoryMore] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [error, setError] = useState("");
  const [viewer, setViewer] = useState<ViewedPhoto | null>(null);
  // Ответ, который обогнал более новый запрос, отбрасывается.
  const request = useRef(0);
  /** Пока идёт действие, панель не закрывается: ошибка останется перед глазами. */
  const busyRef = useRef(false);

  const showDetail = (next: SupplyDetail | null) => {
    setHistoryMore((next?.history.length ?? 0) > HISTORY_PAGE);
    setDetail(next && { ...next, history: next.history.slice(0, HISTORY_PAGE) });
  };
  const load = useCallback(async () => {
    const own = ++request.current;
    setError("");
    try {
      const [card, document] = await Promise.all([
        actId ? loadStockActCard(venueId, actId).then(unwrapAction) : null,
        documentId ? loadSupply(venueId, documentId) : null,
      ]);
      if (own !== request.current) return;
      if (actId && !card) throw new Error("Накладную удалили или она вам недоступна");
      setAct(card);
      showDetail(document);
    } catch (e) {
      if (own === request.current) setError(actionErrorMessage(e, "Не удалось открыть накладную"));
    }
  }, [venueId, actId, documentId]);
  // Строка списка обновилась (провели, прочитали Quick Resto) — карточка перечитывается вслед за ней.
  const status = row.act?.status;
  useEffect(() => {
    void load();
  }, [load, status, row.revision]);

  const moreHistory = async () => {
    const before = detail?.history.at(-1)?.id;
    if (!documentId || !before || historyLoading) return;
    const own = request.current;
    setHistoryLoading(true);
    try {
      const next = await loadSupply(venueId, documentId, before);
      if (own !== request.current) return;
      setHistoryMore(next.history.length > HISTORY_PAGE);
      setDetail((old) => old && { ...old, history: [...old.history, ...next.history.slice(0, HISTORY_PAGE)] });
    } catch (e) {
      toast.error(actionErrorMessage(e, "Не удалось загрузить историю"));
    } finally {
      setHistoryLoading(false);
    }
  };

  const ready = (actId === null || act !== null) && (documentId === null || detail !== null);
  const { data } = row;
  const view = act ? supplyStatusView(act.status) : row.act ? supplyStatusView(row.act.status) : null;
  const totals = act ? supplyTotals(act.lines.map((l) => ({ amountCents: l.amountCents ?? 0, vatRate: l.vatRate ?? 0 }))) : null;
  // Перед проведением накладную исправили прямо в Quick Resto: верим ему, а позиции у нас прежние.
  const changedInQr = act?.status === "posted" && data.processed && totals !== null && data.amountCents !== totals.amountCents;
  const own = row.act?.mine === true;
  const backdated = !!act && Math.abs(Date.parse(act.createdAt) - Date.parse(act.occurredAt)) > 60 * 60_000;
  // У «Без номера» номер дал Quick Resto: он уже в заголовке.
  const quickRestoNumbers = act?.supply?.number ? act.qrNumbers.filter((n) => n !== act.supply!.number) : [];

  const body = !ready ? (
    error ? null : (
      <div role="status" aria-label="Загружаем накладную" className="space-y-5">
        <Skeleton className="h-32 rounded-lg" />
        <Skeleton className="h-5 w-24" />
        <Skeleton className="h-20 rounded-lg" />
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-40 rounded-lg" />
      </div>
    )
  ) : (
    <div className="flex flex-col gap-5">
      <DrawerSummary label="Данные накладной">
        <DrawerSummaryTotal
          label="Сумма накладной"
          hint={totals && !changedInQr ? (totals.vatCents ? `в том числе НДС ${formatCents(totals.vatCents)}` : "без НДС") : undefined}
        >
          {act ? formatCents(changedInQr || !totals ? data.amountCents : totals.amountCents) : money(data.amountCents)}
        </DrawerSummaryTotal>
        <DrawerSummaryItem icon={<CalendarDays />} label="Дата и склад">
          {(act ? formatDayMonthTime(act.occurredAt, new Date(), timezone) : formatDayMonth(data.invoiceDate)) ?? "—"} ·{" "}
          {act?.supply?.storeTitle ?? data.storeTitle}
        </DrawerSummaryItem>
        {act ? (
          <DrawerSummaryItem icon={<DrawerAvatar name={act.author.name} src={act.author.avatarUrl} />} avatar label="Кто внёс">
            {act.author.name}
          </DrawerSummaryItem>
        ) : (
          <>
            <DrawerSummaryItem icon={<FileCheck2 />} label="Проведение">
              {data.processed ? "Проведена в Quick Resto" : "Черновик, не проведена в Quick Resto"}
            </DrawerSummaryItem>
            {data.authorName ? (
              <DrawerSummaryItem icon={<UserRound />} label="Создал в Quick Resto">
                {data.authorName}
              </DrawerSummaryItem>
            ) : null}
          </>
        )}
        {quickRestoNumbers.length > 0 && (
          <DrawerSummaryItem icon={<Hash />} label="Номер в Quick Resto">
            {quickRestoNumbers.map(docNumber).join(", ")}
          </DrawerSummaryItem>
        )}
        {backdated && (
          <DrawerSummaryItem icon={<CalendarClock />} label="Внесена в Sheerly">
            {formatDayMonthTime(act.createdAt, new Date(), timezone)}
          </DrawerSummaryItem>
        )}
        {act?.comment && (
          <DrawerSummaryItem icon={<MessageSquare />} label="Комментарий">
            {act.comment}
          </DrawerSummaryItem>
        )}
      </DrawerSummary>

      {changedInQr && (
        <p role="note" className={WARNING}>
          Накладную изменили в Quick Resto: здесь внесли на {formatCents(totals.amountCents)}, а проведена она на{" "}
          {formatCents(data.amountCents)}. Позиции ниже — как их внесли здесь, точные смотрите в Quick Resto
        </p>
      )}

      {act && <ActSections act={act} onOpenPhoto={setViewer} />}

      {detail && detail.data.issues.length > 0 && (
        <div className={WARNING}>
          <p className="font-medium">Проверьте данные накладной</p>
          <ul className="mt-1 list-inside list-disc space-y-1">
            {detail.data.issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        </div>
      )}

      {detail && rights.finance && (
        <SupplyPaymentPanel
          key={`${detail.id}:${detail.revision}`}
          venue={venueId}
          detail={detail}
          timezone={timezone}
          onChanged={async () => {
            await onChanged();
            await load();
          }}
        />
      )}

      {detail && (
        <DrawerSection title="Данные Quick Resto">
          <dl className="grid gap-3 sm:grid-cols-2">
            <ReadValue label="Отметка об оплате">{detail.data.paid ? "Оплачена" : "Не оплачена"}</ReadValue>
            {detail.data.paidDate ? (
              <ReadValue label="Дата оплаты">{formatDateCell(detail.data.paidDate) ?? "—"}</ReadValue>
            ) : null}
            {detail.data.accountTitle ? <ReadValue label="Счёт оплаты">{detail.data.accountTitle}</ReadValue> : null}
            <ReadValue label="Номер документа">{String(detail.data.id)}</ReadValue>
          </dl>
        </DrawerSection>
      )}

      {detail && (
        <DrawerSection title="История изменений">
          {detail.history.length ? (
            <History entries={detail.history} timezone={timezone} money={money} />
          ) : (
            <p className="text-sm text-muted-foreground">Изменений пока нет</p>
          )}
          {historyMore && (
            <Button variant="outline" size="sm" disabled={historyLoading} onClick={() => void moreHistory()}>
              {historyLoading ? "Загружаем…" : "Показать ещё"}
            </Button>
          )}
        </DrawerSection>
      )}
    </div>
  );

  const footer =
    act && (own || rights.canPost) && hasActActions(act.status, rights.canPost) ? (
      <ActFooter
        busyRef={busyRef}
        card={act}
        own={own}
        canPost={rights.canPost}
        onPosted={(r) => {
          toast.success("Накладная проведена");
          if (r.notice) toast.message(r.notice);
        }}
        onResent={() => void load()}
        onClose={() => {
          busyRef.current = false;
          onClose();
        }}
        onEdit={onEdit}
        onChanged={onChanged}
      />
    ) : undefined;

  return (
    <>
      <EditDrawer
        open={open}
        onOpenChange={(next) => !next && !busyRef.current && onClose()}
        title={`Накладная ${supplyNumber(act?.supply?.number || data.number)}`}
        titleAccessory={
          <>
            {row.missing ? (
              <DrawerStatus label="Нет в Quick Resto" tone="warning" />
            ) : view ? (
              <DrawerStatus label={view.label} tone={view.tone} />
            ) : !data.processed ? (
              <DrawerStatus label="Черновик" tone="neutral" />
            ) : null}
            {documentId && rights.finance && (
              <DrawerStatus label={PAYMENT[row.payment.state].label} tone={PAYMENT[row.payment.state].tone} />
            )}
          </>
        }
        description={act?.supply?.supplierName ?? data.providerName ?? undefined}
        footer={footer}
      >
        {error && (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"
          >
            <p className="min-w-0 flex-1">{error}</p>
            <Button variant="outline" size="sm" className="h-8" onClick={() => void load()}>
              Повторить
            </Button>
          </div>
        )}
        {body}
      </EditDrawer>
      <PhotoViewer photo={viewer} onClose={() => setViewer(null)} />
    </>
  );
}
