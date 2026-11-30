"use client";
/* eslint-disable @next/next/no-img-element -- Фото гостя — приватный адрес /api/media с кэшем браузера, оптимизатор картинок его не трогает. */
import { useState } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { personInitials } from "@/lib/format/initials";
import { formatGuestBirthday } from "@/lib/guests/source";
import type { Guest } from "@/lib/guests/types";

/** Фото гостя или инициалы на сером, как у людей. `large` — 56px для шапки карточки. */
export function GuestAvatar({
  guest,
  large = false,
}: {
  guest: Pick<Guest, "photoUrl"> & { data: { name?: string } };
  large?: boolean;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted font-medium text-muted-foreground",
        large ? "size-14 text-xl font-semibold" : "size-9 text-xs",
      )}
    >
      {guest.photoUrl && failed !== guest.photoUrl ? (
        <img
          src={guest.photoUrl}
          alt=""
          className="size-full object-cover"
          onError={() => setFailed(guest.photoUrl ?? null)}
        />
      ) : (
        personInitials(guest.data.name ?? "")
      )}
    </span>
  );
}

/** Список значений через запятую («Теннис, путешествия»). */
export function ListInput({
  value,
  onChange,
  disabled,
  placeholder,
  id,
  ...aria
}: {
  value?: string[];
  onChange: (values: string[]) => void;
  disabled?: boolean;
  placeholder?: string;
  id?: string;
  "aria-describedby"?: string;
}) {
  const [text, setText] = useState(() => value?.join(", ") ?? "");
  // Значение сбросили снаружи («Отменить» в полосе) — показываем его.
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    const parsed = text.split(",").map((x) => x.trim()).filter(Boolean);
    if (JSON.stringify(parsed) !== JSON.stringify(value ?? [])) setText(value?.join(", ") ?? "");
  }
  return (
    <Input
      id={id}
      {...aria}
      value={text}
      disabled={disabled}
      placeholder={placeholder}
      maxLength={4000}
      onChange={(e) => {
        setText(e.target.value);
        onChange(
          e.target.value
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean),
        );
      }}
    />
  );
}

export function guestBirthday(g: Guest) {
  return formatGuestBirthday({
    day: g.data.day ?? null,
    month: g.data.month ?? null,
    year: g.data.year ?? null,
  });
}

/** Значение поля карточки для истории изменений. */
export function showValue(v: unknown) {
  return Array.isArray(v)
    ? v.join(", ") || "—"
    : typeof v === "boolean"
      ? v
        ? "Да"
        : "Нет"
      : v == null || v === ""
        ? "—"
        : String(v);
}

export const dateTime = (v: string) =>
  new Date(v).toLocaleString("ru-RU", {
    dateStyle: "medium",
    timeStyle: "short",
  });

/**
 * «26 ноября» или «26 ноября 2025», если год не нынешний. Рабочая дата
 * (YYYY-MM-DD) — как есть; момент времени — по часам браузера, как журнал.
 */
export function shortDate(date: string, thisYear = new Date().getFullYear()) {
  const dateOnly = date.length === 10;
  const t = new Date(dateOnly ? `${date}T12:00:00Z` : date);
  const year = dateOnly ? t.getUTCFullYear() : t.getFullYear();
  return t.toLocaleDateString("ru-RU", {
    day: "numeric",
    month: "long",
    ...(year !== thisYear ? { year: "numeric" } : {}),
    ...(dateOnly ? { timeZone: "UTC" } : {}),
  });
}
