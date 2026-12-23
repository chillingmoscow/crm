"use client";

import {
  ACT_CREATING_LOCK_REASON,
  isActCreationActive,
  isActCreationStuck,
} from "@/lib/inventory/act-creation-job";
import { retryInventoryActCreation } from "@/app/(dashboard)/inventory/_actions/create";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { ClipboardCheck, FileX2, Inbox, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { TableRowMenu, type TableRowMenuAction } from "@/components/shared/table";
import { getDeleteLockReason } from "@/lib/inventory/act-status";
import { deleteInventoryDocument } from "@/app/(dashboard)/inventory/_actions/documents";
import type { DocumentListRow } from "@/lib/inventory/list-documents-shared";

import { formatDayMonth } from "@/lib/format/date";
import { docNumber } from "@/lib/format/number";
import { countRu } from "@/lib/format/plural";
import {
  formatSignedMoney,
  signedAmountClass,
  type AmountRoundingScale,
} from "@/lib/format/amount";
import { cn } from "@/lib/utils";

import { PersonChip, inventoryPersonHref, type AssigneeOption } from "./assignee-select";
import { getDocHref, netResultsTotal } from "./documents-table-utils";

/**
 * Подзаголовок актов одной даты: «Среда, 18 ноября · 3 акта · Бар, Кухня» и
 * общий итог справа. Итог — по актам этой даты на странице; сбой итога хотя
 * бы по одному акту — прочерк, как у суммы по выделению.
 */
export function DocumentDateGroupHeader({
  docs,
  timeZone,
  amountRoundingScale,
}: {
  docs: DocumentListRow[];
  /** Пояс заведения: тот же, в котором считается ключ группы. */
  timeZone: string;
  amountRoundingScale: AmountRoundingScale;
}) {
  const date = docs[0]?.invoice_date ? new Date(docs[0].invoice_date) : null;
  const valid = date && !Number.isNaN(date.getTime()) ? date : null;
  const day = valid ? new Intl.DateTimeFormat("ru-RU", { weekday: "long", timeZone }).format(valid) : null;
  const title =
    valid && day
      ? `${day.charAt(0).toLocaleUpperCase("ru")}${day.slice(1)}, ${formatDayMonth(valid, new Date(), timeZone)}`
      : "Без даты";
  const stores = Array.from(new Set(docs.map((doc) => doc.store_title).filter(Boolean))).join(", ");
  const totals = netResultsTotal(docs);
  // Итог — сразу за числом актов, а не у правого края: широкая таблица
  // прокручивается вбок, и край подзаголовка уезжает из вида.
  const total = totals.unavailable ? (
    <span
      className="shrink-0 text-muted-foreground"
      data-tip="По части актов этой даты итог посчитать не удалось, обновите страницу"
    >
      итог —
    </span>
  ) : totals.counted > 0 ? (
    <span
      className="shrink-0 whitespace-nowrap text-muted-foreground"
      data-tip="Итог по актам этой даты: излишки минус недостачи"
      data-tip-sub={
        totals.counted < docs.length
          ? `Посчитано актов: ${totals.counted} из ${docs.length}. У остальных итогов ещё нет`
          : "Без исключённых строк и с учётом пересортов"
      }
    >
      итог{" "}
      <span className={cn("font-medium tabular-nums", signedAmountClass(totals.net))}>
        {formatSignedMoney(totals.net, "RUB", amountRoundingScale)}
      </span>
      {/* На телефоне подсказок нет: неполный итог помечаем прямо в тексте. */}
      {totals.counted < docs.length ? (
        <span className="tabular-nums"> ({totals.counted} из {docs.length})</span>
      ) : null}
    </span>
  ) : null;
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <span className="shrink-0 font-medium text-foreground">{title}</span>
      <span className="shrink-0 text-muted-foreground">· {countRu(docs.length, "акт", "акта", "актов")}</span>
      {total ? <span className="hidden shrink-0 text-muted-foreground sm:inline">·</span> : null}
      {total}
      {stores ? (
        <span
          className="hidden min-w-0 max-w-[40ch] truncate text-muted-foreground sm:inline"
          data-tip={stores}
          data-tip-overflow
        >
          · {stores}
        </span>
      ) : null}
    </div>
  );
}

/**
 * Ячейка исполнителя/проверяющего для пользователя без права назначать.
 * Показывает бейдж сотрудника; для завершённого (locked) акта — ссылку на
 * страницу сотрудника, но только если есть доступ к разделу «Сотрудники»
 * (canViewStaff). Иначе — статичный бейдж; клик по строке открывает акт.
 */
export function ReadonlyPersonCell({
  userId,
  staff,
  locked,
  canViewStaff,
}: {
  userId: string | null;
  staff: AssigneeOption[];
  locked: boolean;
  canViewStaff: boolean;
}) {
  const member = userId ? staff.find((m) => m.id === userId) ?? null : null;
  if (!member) return <span className="text-sm text-muted-foreground">—</span>;
  if (locked && canViewStaff) {
    return <PersonChip person={member} href={inventoryPersonHref(member.id)} />;
  }
  return <PersonChip person={member} />;
}

/** Меню выбора сотрудника в панели массовых действий. */
export function BulkAssignMenu({
  label,
  clearLabel,
  icon,
  staff,
  disabled,
  onPick,
}: {
  label: string;
  /** Первый пункт: снять назначение у всех выбранных актов. */
  clearLabel: string;
  icon?: React.ReactNode;
  staff: AssigneeOption[];
  disabled?: boolean;
  onPick: (userId: string | null) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm" disabled={disabled}>
          {icon}
          {label}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-72 w-56 overflow-y-auto">
        <DropdownMenuItem onClick={() => onPick(null)} className="text-muted-foreground">
          {clearLabel}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {staff.map((member) => (
          <DropdownMenuItem key={member.id} onClick={() => onPick(member.id)}>
            {member.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Подтверждение удаления одного акта: общий диалог, ошибка остаётся в нём. */
export function DeleteActDialog({
  doc,
  open,
  onOpenChange,
  onDeleted,
}: {
  doc: Pick<DocumentListRow, "id" | "document_number" | "status">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted: () => void;
}) {
  // Проведённый акт удаляется через отмену проведения: окно говорит об этом
  // прямо, и только с этим согласием сервер отменит проведение.
  const processed = doc.status === "processed";
  const [isDeleting, startDelete] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const runDelete = () => {
    setError(null);
    startDelete(async () => {
      try {
        const result = await deleteInventoryDocument({ documentId: doc.id, allowUnprocess: processed });
        if (result.error) {
          setError(result.error);
          return;
        }
        toast.success(`Акт ${docNumber(doc.document_number)} удалён`, {
          description: result.notice ?? (processed ? "Проведение в Quick Resto отменено, остатки пересчитаны." : undefined),
        });
        onOpenChange(false);
        onDeleted();
      } catch {
        setError("Не удалось удалить акт. Попробуйте ещё раз.");
      }
    });
  };

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setError(null);
        onOpenChange(next);
      }}
      title={processed ? `Отменить проведение и удалить акт ${docNumber(doc.document_number)}?` : `Удалить акт ${docNumber(doc.document_number)}?`}
      consequences={[
        ...(processed
          ? [
              {
                kind: "unlink" as const,
                text: "Проведение акта в Quick Resto отменится: остатки склада пересчитаются, недостача и излишки по акту уйдут",
              },
            ]
          : []),
        { kind: "remove", text: "Акт и все его позиции удалятся здесь и в Quick Resto" },
        { kind: "info", text: "Если Quick Resto не подтвердит удаление, акт останется и там, и здесь" },
        { kind: "irreversible", text: "Нельзя отменить" },
      ]}
      confirmLabel={processed ? "Отменить проведение и удалить" : "Удалить акт"}
      pendingLabel={processed ? "Отменяем проведение…" : "Удаляем…"}
      destructive
      busy={isDeleting}
      error={error}
      onConfirm={runDelete}
    />
  );
}

/** Меню «⋯» строки: открыть акт; удалить — только когда удаление доступно. */
export function DocumentRowMenu({
  doc,
  canManage,
  canViewResults,
  ownResultsFor,
}: {
  doc: DocumentListRow;
  canManage: boolean;
  canViewResults: boolean;
  ownResultsFor: string | null;
}) {
  const router = useRouter();
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const deleteLockReason = isActCreationActive(doc.creation)
    ? ACT_CREATING_LOCK_REASON
    : getDeleteLockReason({
        status: doc.status,
        resultsSnapshotAt: doc.results_snapshot_at,
      });

  const actions = useMemo(() => {
    const items: TableRowMenuAction[] = [
      {
        label: "Открыть акт",
        icon: <ClipboardCheck className="h-4 w-4" />,
        onSelect: () => router.push(getDocHref(doc, canViewResults, ownResultsFor)),
      },
    ];
    // Позиции добавились не все и попытки кончились — повторить отсюда:
    // добавятся только недостающие.
    if (canManage && isActCreationStuck(doc.creation)) {
      items.push({
        label: "Повторить добавление позиций",
        icon: <RotateCcw className="h-4 w-4" />,
        onSelect: () => {
          void retryInventoryActCreation({ documentId: doc.id }).then((result) => {
            if (result.error) {
              toast.error(result.error);
              return;
            }
            toast.success("Добавление позиций продолжается");
            router.refresh();
          });
        },
      });
    }
    // Акт с утверждёнными итогами и акт, который ещё создаётся, удалить
    // нельзя — серверный экшен всё равно откажет. Пункт меню, который заведомо
    // закончится ошибкой, не показываем.
    if (canManage && deleteLockReason === null) {
      items.push({
        label: "Удалить акт",
        icon: <Trash2 className="h-4 w-4" />,
        destructive: true,
        separatorBefore: true,
        onSelect: () => setConfirmDeleteOpen(true),
      });
    }
    return items;
  }, [doc, router, canManage, canViewResults, ownResultsFor, deleteLockReason]);

  return (
    <>
      <TableRowMenu actions={actions} />
      <DeleteActDialog
        doc={doc}
        open={confirmDeleteOpen}
        onOpenChange={setConfirmDeleteOpen}
        onDeleted={() => router.refresh()}
      />
    </>
  );
}

/** Пустой список: ничего не найдено по условиям или актов ещё нет. */
export function DocumentsEmptyState({
  canSync,
  hasActive,
  syncing,
  onClearAll,
  onSync,
}: {
  canSync: boolean;
  hasActive: boolean;
  syncing: boolean;
  onClearAll: () => void;
  onSync: () => void;
}) {
  if (hasActive) {
    return (
      <EmptyState
        icon={FileX2}
        title="Актов не найдено"
        description="Измените условия поиска или сбросьте фильтры"
        action={
          <Button variant="outline" onClick={onClearAll}>
            Сбросить поиск и фильтры
          </Button>
        }
      />
    );
  }
  return (
    <EmptyState
      icon={Inbox}
      title="Актов инвентаризации пока нет"
      description={
        canSync
          ? "Создайте акт в Quick Resto и синхронизируйте список"
          : "Акты появятся после синхронизации с Quick Resto"
      }
      action={
        canSync ? (
          <Button onClick={onSync} disabled={syncing}>
            <RefreshCw className={syncing ? "animate-spin" : undefined} />
            {syncing ? "Синхронизируем…" : "Синхронизировать"}
          </Button>
        ) : null
      }
    />
  );
}
