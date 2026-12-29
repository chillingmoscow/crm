"use client";
/* eslint-disable @next/next/no-img-element */
import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, ChevronDown, History, UserPlus, Users } from "lucide-react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { dateInZone } from "@/lib/schedule/utils";
import { CASUAL_RECENT_DAYS, splitCasualEmployees } from "@/lib/schedule/casual-recency";
import type { ScheduleData } from "@/lib/schedule/types";
import { personInitials } from "@/lib/format/initials";
import { avatarThumbUrl } from "@/lib/people/avatar-thumb";
import { sortEmployees } from "@/lib/people/employee-order";
import { cn } from "@/lib/utils";

type Option = {
  value: string;
  name: string;
  hint: string;
  avatar?: string | null;
  disabled?: boolean;
  disabledHint?: string;
};

/**
 * Кого можно поставить на смену: штатные (видимые в графике), актуальные
 * разовые и бывшие разовые — без смен последние CASUAL_RECENT_DAYS дней.
 * Общий список для выбора в форме и полосы сотрудников в виде «По шаблонам».
 */
export function employeeOptions(
  data: ScheduleData,
  {
    value = null,
    unavailable,
    includeCasual = true,
  }: { value?: string | null; unavailable?: Set<string | null>; includeCasual?: boolean } = {},
) {
  const busy = (key: string) => unavailable?.has(key) ?? false;
  const staff: Option[] = data.staff
    .filter((s) => s.show_in_schedule || s.user_id === value)
    .map((s) => ({
      value: s.user_id,
      name: [s.first_name, s.last_name].filter(Boolean).join(" ") || s.role_name,
      hint: s.role_name,
      avatar: s.avatar_url,
      disabled: busy(s.user_id),
      disabledHint: busy(s.user_id) ? "уже в расписании" : undefined,
    }));
  const keep = value?.startsWith("payroll:") ? [value.slice(8)] : [];
  // Переведённый в штат и уволенный разовый остаются в справочнике только
  // ради подписи прошлых смен — в выборе их нет (кроме уже стоящего на этой
  // смене); переведённого назначают штатным.
  const casuals = (data.casualEmployees ?? []).filter(
    (e) => (!e.staff_user_id && !e.dismissed) || keep.includes(e.id),
  );
  const split = splitCasualEmployees({
    employees: includeCasual ? casuals : casuals.filter((e) => keep.includes(e.id)),
    today: dateInZone(new Date(), data.timezone),
    shiftDates: data.shifts
      .filter((s) => s.payroll_employee_id)
      .map((s) => ({
        employeeId: s.payroll_employee_id!,
        date: dateInZone(s.starts_at, data.timezone),
      })),
    keep,
  });
  const toOption = (e: (typeof casuals)[number]): Option => {
    const key = `payroll:${e.id}`;
    return {
      value: key,
      name: e.name,
      hint: `${e.role_name} · подменный`,
      disabled: busy(key),
      disabledHint: busy(key) ? "уже в расписании" : undefined,
    };
  };
  // Внутри каждой группы — по алфавиту; «бывшие разовые» и так отдельной группой внизу.
  return {
    staff: sortEmployees(staff),
    recent: sortEmployees(split.recent.map(toOption)),
    former: sortEmployees(split.former.map(toOption)),
  };
}

function Avatar({ name, src }: { name: string; src?: string | null }) {
  return src ? (
    <img src={avatarThumbUrl(src) ?? src} alt="" className="size-7 shrink-0 rounded-full object-cover" />
  ) : (
    <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground">
      {personInitials(name)}
    </span>
  );
}

/**
 * Выбор исполнителя смены: штатные сотрудники, актуальные разовые и (по
 * поиску или по кнопке) бывшие разовые — те, у кого не было смен
 * последние CASUAL_RECENT_DAYS дней.
 *
 * value: user_id штатного, `payroll:<id>` разового или null. Нового разового
 * сначала добавляют в «Сотрудниках» (там он получает PIN Quick Resto).
 */
export function EmployeePicker({
  data,
  value,
  onChange,
  disabled,
  unavailable,
  emptyLabel,
  includeCasual = true,
  addCasualLink = false,
  compact = false,
  placeholder,
  attention = false,
  label = "Сотрудник",
  id,
}: {
  data: ScheduleData;
  value: string | null;
  onChange: (value: string | null) => void;
  disabled?: boolean;
  /** Уже занятые в этот день — показываются, но выбрать нельзя. */
  unavailable?: Set<string | null>;
  /** Подпись пункта «без сотрудника»; без неё такого пункта нет. */
  emptyLabel?: string;
  includeCasual?: boolean;
  /** Ведёт в «Сотрудники → Добавить → Подменный». */
  addCasualLink?: boolean;
  /** Ячейка таблицы: только имя — без фото, должности и стрелки. */
  compact?: boolean;
  /** Подпись невыбранного, если она не совпадает с `emptyLabel`. */
  placeholder?: string;
  /** Здесь нужно выбрать человека: рамка предупреждения. */
  attention?: boolean;
  /** Имя кнопки для скринридера. */
  label?: string;
  id?: string;
}) {
  const router = useRouter();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [showFormer, setShowFormer] = useState(false);

  const { staff, recent, former } = useMemo(
    () => employeeOptions(data, { value, unavailable, includeCasual }),
    [data, value, unavailable, includeCasual],
  );

  const all = [...staff, ...recent, ...former];
  const selected = all.find((o) => o.value === value);
  const searching = search.trim().length > 0;
  const formerVisible = showFormer || searching;

  const pick = (next: string | null) => {
    onChange(next);
    setOpen(false);
  };
  const item = (o: Option) => (
    <CommandItem
      key={o.value}
      value={o.value}
      keywords={[o.name, o.hint]}
      disabled={o.disabled}
      onSelect={() => pick(o.value)}
      className="gap-2.5 px-2 py-1.5"
    >
      <Avatar name={o.name} src={o.avatar} />
      <span className="min-w-0 flex-1">
        <span className="block break-words text-sm">{o.name}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {o.disabledHint ?? o.hint}
        </span>
      </span>
      {o.value === value && <Check className="size-4 shrink-0 text-brand" />}
    </CommandItem>
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setSearch("");
          setShowFormer(false);
        }
      }}
    >
      <PopoverTrigger asChild>
        <button
          ref={trigger}
          id={id}
          type="button"
          aria-expanded={open}
          aria-label={compact ? `${label}: ${selected?.name ?? placeholder ?? emptyLabel ?? "не выбран"}` : label}
          disabled={disabled}
          className={cn(
            "flex min-h-10 w-full min-w-0 items-center gap-2 rounded-md border border-input bg-background px-3 py-1 text-left text-sm font-normal outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
            compact && "px-2",
            attention && "border-amber-500/60",
          )}
        >
          {selected && compact ? (
            <span className="min-w-0 flex-1 break-words leading-tight">{selected.name}</span>
          ) : selected ? (
            <>
              <Avatar name={selected.name} src={selected.avatar} />
              <span className="min-w-0 flex-1 break-words">
                {selected.name}
                <span className="text-muted-foreground"> · {selected.hint}</span>
              </span>
            </>
          ) : (
            <span className={cn("min-w-0 flex-1 text-muted-foreground", compact ? "break-words leading-tight" : "truncate")}>
              {placeholder ?? emptyLabel ?? "Выберите сотрудника"}
            </span>
          )}
          {!compact && <ChevronDown className="size-4 shrink-0 opacity-50" />}
        </button>
      </PopoverTrigger>
      {/* Внутри drawer'а — портал в диалог, чтобы список прокручивался колесом. */}
      <PopoverContent
        portalContainer={trigger.current?.closest<HTMLElement>('[role="dialog"]')}
        align="start"
        sideOffset={6}
        className="w-[var(--radix-popover-trigger-width)] min-w-72 max-w-[calc(100vw-32px)] p-0"
      >
        <Command>
          <CommandInput value={search} onValueChange={setSearch} placeholder="Имя или должность" />
          <CommandList className="max-h-[min(360px,50dvh)] overscroll-contain [scrollbar-width:thin]">
            <CommandEmpty>Сотрудник не найден</CommandEmpty>
            {emptyLabel && (
              <CommandGroup>
                <CommandItem
                  value="__none__"
                  keywords={[emptyLabel, "без сотрудника", "открытая"]}
                  onSelect={() => pick(null)}
                  className="gap-2.5 px-2 py-1.5"
                >
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                    <Users className="size-3.5" />
                  </span>
                  <span className="flex-1 text-sm">{emptyLabel}</span>
                  {value === null && <Check className="size-4 shrink-0 text-brand" />}
                </CommandItem>
              </CommandGroup>
            )}
            {staff.length > 0 && <CommandGroup heading="Сотрудники">{staff.map(item)}</CommandGroup>}
            {recent.length > 0 && <CommandGroup heading="Подменные">{recent.map(item)}</CommandGroup>}
            {formerVisible && former.length > 0 && (
              <CommandGroup heading={`Бывшие подменные · без смен больше ${CASUAL_RECENT_DAYS} дней`}>
                {former.map(item)}
              </CommandGroup>
            )}
            {((!formerVisible && former.length > 0) || addCasualLink) && <CommandSeparator />}
            {!formerVisible && former.length > 0 && (
              <CommandGroup>
                <CommandItem
                  value="__show_former__"
                  onSelect={() => setShowFormer(true)}
                  className="gap-2.5 px-2 py-2 text-muted-foreground"
                >
                  <History className="size-4" />
                  Показать бывших подменных · {former.length}
                </CommandItem>
              </CommandGroup>
            )}
            {addCasualLink && (
              <CommandGroup>
                <CommandItem
                  value="__add_casual__"
                  keywords={["новый подменный сотрудник", "разовый", "добавить"]}
                  onSelect={() => router.push("/people/staff?add=casual")}
                  className="gap-2.5 px-2 py-2 text-muted-foreground"
                >
                  <UserPlus className="size-4" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm text-foreground">Добавить подменного</span>
                    <span className="block text-xs">В «Сотрудниках» он получит PIN Quick Resto</span>
                  </span>
                </CommandItem>
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
