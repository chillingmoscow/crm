"use client";
import { ArrowUpDown, Eye } from "lucide-react";
import { TEMPLATE_SORTS, TEMPLATE_SORT_LABELS, type TemplateSort } from "@/lib/schedule/template-order";
import type { ScheduleView } from "@/lib/schedule/view-pref";
import { ToolbarChoiceMenu } from "./toolbar-choice-menu";

export type { ScheduleView };

export const VIEWS: { value: ScheduleView; label: string }[] = [
  { value: "week", label: "По сотрудникам" },
  { value: "templates", label: "По шаблонам" },
  { value: "list", label: "Список" },
  // Задачи — отдельным видом: в сетке смен они раздували строки (Павел, 29.11.2026).
  { value: "tasks", label: "Задачи" },
];

/** Иконка-кнопка в тулбаре расписания: выбор раскладки. */
export function ViewMenu({
  value,
  onChange,
}: {
  value: ScheduleView;
  onChange: (view: ScheduleView) => void;
}) {
  return <ToolbarChoiceMenu icon={<Eye />} label="Вид" options={VIEWS} value={value} onChange={onChange} />;
}

/** Порядок строк в виде «По шаблонам» (и на картинке расписания). */
export function TemplateSortMenu({
  value,
  onChange,
}: {
  value: TemplateSort;
  onChange: (sort: TemplateSort) => void;
}) {
  return (
    <ToolbarChoiceMenu
      icon={<ArrowUpDown />}
      label="Сортировка"
      options={TEMPLATE_SORTS.map((sort) => ({ value: sort, label: TEMPLATE_SORT_LABELS[sort] }))}
      value={value}
      onChange={onChange}
    />
  );
}
