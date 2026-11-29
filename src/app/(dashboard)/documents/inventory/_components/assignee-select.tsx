"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { UserPlus } from "lucide-react";
import { toast } from "sonner";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { conflictHint } from "@/lib/inventory/act-assignment";
import { assignInventoryDocument } from "@/app/(dashboard)/inventory/_actions/assignment";
import { personInitials } from "@/lib/format/initials";
import { avatarThumbUrl } from "@/lib/people/avatar-thumb";

const UNASSIGNED_VALUE = "__unassigned__";

export type AssigneeOption = {
  id: string;
  name: string;
  /** Фото из профиля; нет — инициалы. */
  avatarUrl?: string | null;
};

/**
 * Inline-выбор ответственного в строке акта.
 * - Если можно менять (lockReason=null): назначен → бейдж с инициалами +
 *   ФИО, click раскрывает Select. Не назначен → ghost-кнопка «Назначить».
 * - Если менять нельзя (lockReason передан, статус `processed` — см.
 *   documents-table.tsx → getAssignLockReason): бейдж
 *   становится ссылкой на страницу сотрудника (`?from=inventory`, чтобы
 *   хлебная крошка вернула в список актов).
 */
export function AssigneeSelect({
  documentId,
  assignedTo,
  staff,
  options,
  blockedUserId,
  disabled,
  lockReason,
  linkToPerson = false,
}: {
  documentId: string;
  assignedTo: string | null;
  /** Справочник имён: по нему показываем текущего человека, даже если права
   *  на роль у него уже нет. */
  staff: AssigneeOption[];
  /** Кого можно выбрать (есть право на роль в заведении акта). По умолчанию —
   *  весь справочник. */
  options?: AssigneeOption[];
  /** Человек на второй роли этого акта: виден в списке, но выбрать нельзя —
   *  исполнитель и проверяющий должны быть разными людьми. */
  blockedUserId?: string | null;
  disabled?: boolean;
  /** Если задано — Select не рендерится, бейдж (ссылка на профиль при linkToPerson). */
  lockReason?: string | null;
  /** Делать бейдж в locked-режиме ссылкой на страницу сотрудника. Только
   *  при доступе к разделу «Сотрудники» (people.view_staff). */
  linkToPerson?: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const assigned = assignedTo ? staff.find((p) => p.id === assignedTo) ?? null : null;

  // ── Locked-state: бейдж (ссылка на сотрудника, если есть доступ) ────────
  if (lockReason) {
    return assigned ? (
      <PersonChip person={assigned} href={linkToPerson ? inventoryPersonHref(assigned.id) : null} />
    ) : (
      <span className="text-sm text-muted-foreground" data-tip={lockReason}>
        —
      </span>
    );
  }

  const onChange = async (value: string) => {
    const next = value === UNASSIGNED_VALUE ? null : value;
    if (next === assignedTo) return;
    setPending(true);
    try {
      const result = await assignInventoryDocument({ documentId, assignedTo: next });
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success("Исполнитель обновлён");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Не удалось обновить исполнителя");
    } finally {
      setPending(false);
    }
  };

  return (
    <Select
      value={assignedTo ?? UNASSIGNED_VALUE}
      onValueChange={onChange}
      disabled={disabled || pending}
    >
      <SelectTrigger
        className={cn(
          "h-8 w-full max-w-full justify-start gap-2 truncate rounded-full px-1 [&>svg:last-child]:opacity-40",
          assigned
            ? "border-transparent bg-muted/60 hover:bg-muted text-foreground"
            : "border-dashed text-muted-foreground hover:text-foreground",
        )}
      >
        {assigned ? (
          <>
            <AssigneeAvatar name={assigned.name} src={assigned.avatarUrl} />
            <span className="truncate text-sm">{assigned.name}</span>
          </>
        ) : (
          <>
            <UserPlus className="h-3.5 w-3.5 ml-1.5" />
            <span className="text-sm">Назначить</span>
          </>
        )}
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={UNASSIGNED_VALUE}>
          <span className="inline-flex items-center gap-2 text-muted-foreground">
            <UserPlus className="h-3.5 w-3.5" />
            Не назначен
          </span>
        </SelectItem>
        {(options ?? staff).map((member) => {
          const blocked = member.id === blockedUserId;
          return (
            <SelectItem key={member.id} value={member.id} disabled={blocked}>
              <span className="inline-flex items-center gap-2">
                <AssigneeAvatar name={member.name} src={member.avatarUrl} muted={blocked} />
                <span className="flex flex-col">
                  <span>{member.name}</span>
                  {blocked ? (
                    <span className="text-xs text-muted-foreground">{conflictHint("assignee")}</span>
                  ) : null}
                </span>
              </span>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}

/** Ссылка на страницу сотрудника из акта; ?from=inventory → хлебная крошка
 *  на странице сотрудника вернёт обратно в «Акты инвентаризации». */
export function inventoryPersonHref(userId: string): string {
  return `/people/staff/${userId}?from=inventory`;
}

/**
 * Бейдж сотрудника (аватар + ФИО) для read-only ячеек строки акта. Если
 * передан href — кликабелен (ведёт на страницу сотрудника), иначе статичен.
 * Используется в AssigneeSelect/ReviewerSelect (locked) и в documents-table
 * для пользователей без права назначать.
 */
export function PersonChip({
  person,
  href,
}: {
  person: AssigneeOption;
  href?: string | null;
}) {
  const baseClass =
    "inline-flex h-8 max-w-full items-center gap-2 truncate rounded-full bg-muted/60 px-1.5 text-sm text-muted-foreground";
  const inner = (
    <>
      <AssigneeAvatar name={person.name} src={person.avatarUrl} muted />
      {/* Кликабельное имя (DS → «Аватары и изображения»): синеет только имя, чип не меняется. */}
      <span className={cn("truncate", href && "transition-colors duration-200 group-hover:text-brand group-focus-visible:text-brand")}>
        {person.name}
      </span>
    </>
  );
  return href ? (
    <Link
      href={href}
      data-tip={`Открыть профиль · ${person.name}`}
      className={cn(baseClass, "group")}
    >
      {inner}
    </Link>
  ) : (
    <span className={baseClass} data-tip={person.name}>
      {inner}
    </span>
  );
}

/**
 * Кружок 24px человека в выборе исполнителя и проверяющего: фото (уменьшенная
 * копия через оптимизатор, браузер держит её месяц), без фото или пока оно не
 * загрузилось — инициалы (`muted` — серые инициалы для бейджа без выбора).
 */
export function AssigneeAvatar({
  name,
  src,
  muted = false,
}: {
  name: string;
  src?: string | null;
  muted?: boolean;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const photo = src && failed !== src ? avatarThumbUrl(src, 64) : null;
  if (photo) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={photo}
        alt=""
        aria-hidden="true"
        loading="lazy"
        onError={() => setFailed(src ?? null)}
        className="h-6 w-6 shrink-0 rounded-full bg-muted object-cover"
      />
    );
  }
  const initials = personInitials(name);
  return (
    <div
      aria-hidden="true"
      className={cn(
        "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-medium",
        muted ? "bg-muted text-muted-foreground" : "bg-brand/15 text-brand",
      )}
    >
      {initials}
    </div>
  );
}
