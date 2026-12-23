"use client";

import Link from "next/link";
import { useId, useState, type ReactNode } from "react";
import { ChevronRight, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { ConfirmDialog } from "./confirm-dialog";
import { cn } from "@/lib/utils";
import { useLeaveGuard } from "./leave-guard";

/**
 * Список настроек: строка «название, текущее значение, Изменить», правка — в
 * боковой панели. Стоит внутри `ProfileSection`. Правила —
 * `docs/design-system.md`, «Список настроек».
 */
export function SettingsList({ children }: { children: ReactNode }) {
  return <ul className="-my-1 divide-y">{children}</ul>;
}

/** Невидимая накладка: нажимается вся строка, а не только подпись справа. */
const rowTarget = "after:absolute after:inset-0 after:content-['']";

export function SettingsRow({
  title,
  value,
  on,
  onLabel = "Включено",
  offLabel = "Выключено",
  action = "Изменить",
  onAction,
  href,
  disabled,
  children,
}: {
  title: string;
  /** Что настроено сейчас. Несколько строк — массивом, без склейки точками. */
  value?: ReactNode | string[];
  /** Состояние правила бейджем; `undefined` — включать нечего. */
  on?: boolean;
  onLabel?: string;
  offLabel?: string;
  action?: string;
  onAction?: () => void;
  href?: string;
  disabled?: boolean;
  /** Под значением: ход пересчёта, ошибка. */
  children?: ReactNode;
}) {
  const lines = Array.isArray(value) ? value.filter(Boolean) : value ? [value] : [];
  const label = `${action}: ${title}`;
  // На телефоне «Изменить» у каждой строки забирало бы место у значения: там
  // остаётся стрелка, нажимается вся строка. Особое действие подписано всегда.
  const chevron = action === "Изменить";
  const face = chevron ? (
    <>
      <span className="hidden sm:inline">{action}</span>
      <ChevronRight className="size-4 text-muted-foreground sm:hidden" aria-hidden />
    </>
  ) : (
    action
  );
  const target = cn("static shrink-0", rowTarget, chevron && "max-sm:w-auto max-sm:border-0 max-sm:bg-transparent max-sm:px-0");
  return (
    <li className="relative flex items-center justify-between gap-4 py-3">
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm font-medium">{title}</span>
          {on !== undefined && (
            <StatusBadge tone={on ? "success" : "neutral"}>{on ? onLabel : offLabel}</StatusBadge>
          )}
        </div>
        {lines.map((line, i) => (
          <p key={i} className="break-words text-[13px] leading-snug text-muted-foreground">
            {line}
          </p>
        ))}
        {children}
      </div>
      {href ? (
        <Button variant="outline" size="sm" className={target} asChild>
          <Link href={href} aria-label={label}>{face}</Link>
        </Button>
      ) : onAction ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={target}
          aria-label={label}
          disabled={disabled}
          onClick={onAction}
        >
          {face}
        </Button>
      ) : null}
    </li>
  );
}

/** Место строк, пока настройки читаются: список не прыгает. */
export function SettingsRowsSkeleton({ rows = 1, label }: { rows?: number; label: string }) {
  return (
    <>
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} aria-busy="true" aria-label={i ? undefined : label} className="space-y-2 py-3">
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-3.5 w-2/3" />
        </li>
      ))}
    </>
  );
}

/**
 * Панель правки одной настройки: «Отмена» и «Сохранить» в подвале, закрытие с
 * правками спрашивает подтверждение, после успешного сохранения закрывается.
 * Значения держит экран: `onReset` возвращает сохранённые.
 */
export function SettingsEditDrawer({
  open,
  onClose,
  title,
  description,
  dirty,
  saving = false,
  blocked,
  readOnly = false,
  onSave,
  onReset,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  dirty: boolean;
  saving?: boolean;
  /** Почему сохранить нельзя: пишем над кнопками, «Сохранить» неактивна. */
  blocked?: string | null;
  readOnly?: boolean;
  /** `false` — не удалось: причину экран показал сам, панель остаётся. */
  onSave: () => Promise<boolean>;
  onReset: () => void;
  children: ReactNode;
}) {
  const id = useId();
  const [discard, setDiscard] = useState(false);
  const leaveDialog = useLeaveGuard(open && dirty && !saving);
  const close = () => {
    if (saving) return;
    if (dirty) setDiscard(true);
    else onClose();
  };
  return (
    <>
      <EditDrawer
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        title={title}
        description={description}
        footer={
          readOnly ? (
            <Button type="button" variant="outline" onClick={close}>Закрыть</Button>
          ) : (
            <>
              <Button type="button" variant="outline" disabled={saving} onClick={close}>Отмена</Button>
              <Button type="submit" form={id} disabled={!dirty || saving || Boolean(blocked)}>
                {saving ? "Сохраняем…" : "Сохранить"}
              </Button>
            </>
          )
        }
      >
        <form
          id={id}
          noValidate
          className="flex min-w-0 flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!dirty || saving || blocked || readOnly) return;
            void onSave().then((saved) => {
              if (saved) onClose();
            });
          }}
        >
          {children}
          {dirty && blocked && (
            <p role="status" className="text-sm text-amber-700 dark:text-amber-400">{blocked}</p>
          )}
        </form>
      </EditDrawer>
      <ConfirmDialog
        open={discard}
        onOpenChange={setDiscard}
        title="Не сохранять изменения?"
        description="Введённые значения пропадут, настройка останется прежней."
        confirmLabel="Не сохранять"
        cancelLabel="Продолжить правку"
        destructive
        icon={Undo2}
        onConfirm={() => {
          setDiscard(false);
          onReset();
          onClose();
        }}
      />
      {leaveDialog}
    </>
  );
}
