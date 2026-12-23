"use client";

import Link from "next/link";

import { PersonAvatar } from "@/components/people/person-avatar";

/** Shared employee identity for payroll and sales. */
export function EmployeeIdentity({
  name,
  role,
  avatarUrl,
  onShift = false,
  href,
  tone,
}: {
  name: string;
  role?: string | null;
  avatarUrl?: string | null;
  /** Сейчас на смене: зелёная точка на аватаре. */
  onShift?: boolean;
  /**
   * Куда ведёт имя. Правило дизайн-системы «Кликабельное имя»: имя — ссылка,
   * при наведении синеет (text-brand), аватар и должность не меняются.
   * Клик по имени не открывает то, что открывает строка.
   */
  href?: string;
  /** Цвет подразделения под инициалами (`PersonAvatar.tone`). */
  tone?: string | null;
}) {
  return (
    <span className="flex min-w-0 items-center gap-3">
      {/* Строка таблицы сама кликабельна — тихий аватар без карточки фото. */}
      <PersonAvatar src={avatarUrl ?? null} name={name} interactive={false} onShift={onShift} tone={tone} />
      <span className="flex min-w-0 flex-col gap-1">
        {href ? (
          <Link
            href={href}
            onClick={(e) => e.stopPropagation()}
            className="line-clamp-2 break-words text-[13px] font-medium leading-5 transition-colors duration-200 hover:text-brand focus-visible:text-brand focus-visible:outline-none"
          >
            {name}
          </Link>
        ) : (
          <span className="line-clamp-2 break-words text-[13px] font-medium leading-5">
            {name}
          </span>
        )}
        <span className="line-clamp-2 break-words text-[11px] font-normal leading-4 text-muted-foreground">
          {role || "Должность не указана"}
        </span>
      </span>
    </span>
  );
}
