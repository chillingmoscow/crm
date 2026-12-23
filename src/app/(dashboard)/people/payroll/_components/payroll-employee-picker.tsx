"use client";

import { useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandInput, CommandList, CommandEmpty, CommandItem } from "@/components/ui/command";
import { sortEmployees } from "@/lib/people/employee-order";
import { PayrollEmployeeCell } from "./payroll-employee-cell";

type EmployeeOption = { id: string; name: string; role_name?: string | null; avatar_url?: string | null; department_color?: string | null; on_shift?: boolean; active?: boolean };

/** Shared single/multiple employee selection; callers retain eligibility rules. */
export function PayrollEmployeePicker({ id, employees, selectedIds, onChange, multiple = false, disabled = false, aside }: {
  id?: string;
  /** Справа в строке варианта, перед галочкой: например, остаток сотрудника. */
  aside?: (employee: EmployeeOption) => ReactNode;
  employees: EmployeeOption[];
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  multiple?: boolean;
  disabled?: boolean;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const employee = employees.find((e) => e.id === selectedIds[0]);
  return <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setSearch(""); }}>
    <PopoverTrigger asChild>
      <Button id={id} ref={trigger} type="button" variant="outline" role="combobox" aria-expanded={open} aria-label={multiple ? "Выбрать сотрудников" : "Выбрать сотрудника"}
        disabled={disabled} className="h-auto min-h-12 w-full justify-between gap-3 px-3 py-2 text-left font-normal">
        {!multiple && employee ? <PayrollEmployeeCell name={employee.name} role={employee.role_name} avatarUrl={employee.avatar_url} tone={employee.department_color} onShift={employee.on_shift}/> : <span className="text-[13px]">{multiple ? selectedIds.length ? `Добавить сотрудника · выбрано ${selectedIds.length}` : "Выберите сотрудников" : "Выберите сотрудника"}</span>}
        <ChevronDown size={16} className="shrink-0 text-muted-foreground"/>
      </Button>
    </PopoverTrigger>
    {/* Keep the scrollable popup within the modal scroll lock. */}
    <PopoverContent portalContainer={trigger.current?.closest<HTMLElement>('[role="dialog"]')} align="start" className="w-[var(--radix-popover-trigger-width)] max-w-[calc(100vw-32px)] p-0">
      <Command>
        <CommandInput ref={input} value={search} onValueChange={setSearch} placeholder="Имя или должность"/>
        <CommandList className="max-h-[min(320px,50dvh)] overscroll-contain touch-pan-y [scrollbar-width:thin]">
          <CommandEmpty>Сотрудник не найден</CommandEmpty>
          {sortEmployees(employees).map((e) => <CommandItem key={e.id} value={`${e.name} ${e.role_name ?? ""} ${e.id}`} className="gap-3 px-3 py-2.5"
            onSelect={() => {
              onChange(multiple ? selectedIds.includes(e.id) ? selectedIds.filter((id) => id !== e.id) : [...selectedIds, e.id] : [e.id]);
              if (!multiple) setOpen(false);
              // В списке из нескольких: после выбора запрос стирается, курсор
              // остаётся в поиске — следующего сотрудника набирают сразу.
              else { setSearch(""); input.current?.focus(); }
            }}>
            <PayrollEmployeeCell name={e.name} role={e.role_name} avatarUrl={e.avatar_url} tone={e.department_color} onShift={e.on_shift}/>
            {aside && <span className="ml-auto shrink-0 text-right text-[13px]">{aside(e)}</span>}
            {/* Место под галочку держим и у невыбранных: суммы справа стоят ровным столбцом. */}
            {aside
              ? <Check size={16} aria-hidden className={`shrink-0 text-brand ${selectedIds.includes(e.id) ? "" : "invisible"}`}/>
              : selectedIds.includes(e.id) && <Check size={16} className="ml-auto shrink-0 text-brand"/>}
          </CommandItem>)}
        </CommandList>
      </Command>
    </PopoverContent>
  </Popover>;
}
