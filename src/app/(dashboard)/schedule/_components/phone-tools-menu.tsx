"use client";
import { MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { isScheduleView, type ScheduleView } from "@/lib/schedule/view-pref";
import { isTemplateSort, TEMPLATE_SORT_LABELS, TEMPLATE_SORTS, type TemplateSort } from "@/lib/schedule/template-order";
import { useScheduleImage, type ScheduleImageParams } from "./schedule-image-menu";
import { VIEWS } from "./view-menu";

/** Строка меню на телефоне — не ниже 40px. */
const ROW = "min-h-10";

/**
 * Инструменты расписания на телефоне одной кнопкой «⋯»: вид, сортировка,
 * полоса шаблонов, картинка. Рядом с периодом, поиском и фильтрами отдельным
 * иконкам не хватает строки, и шапка вырастала до трёх рядов.
 */
export function PhoneToolsMenu({
  view,
  onViewChange,
  sort,
  strip,
  image,
}: {
  view: ScheduleView;
  onViewChange: (view: ScheduleView) => void;
  /** Порядок строк; только в виде «По шаблонам». */
  sort?: { value: TemplateSort; onChange: (sort: TemplateSort) => void };
  /** Полоса «Шаблоны смен»: нажатие на шаблон создаёт смену. */
  strip?: { open: boolean; onChange: (open: boolean) => void };
  image: ScheduleImageParams;
}) {
  const { items, dialog } = useScheduleImage(image);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="Вид и другие действия"
            className="touch-target h-8 w-8 border-border text-muted-foreground"
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" collisionPadding={12} className="w-64">
          <DropdownMenuLabel>Вид</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={view} onValueChange={(next) => isScheduleView(next) && onViewChange(next)}>
            {VIEWS.map((option) => (
              <DropdownMenuRadioItem key={option.value} value={option.value} className={ROW}>
                {option.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          {sort && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Сортировка</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={sort.value}
                onValueChange={(next) => isTemplateSort(next) && sort.onChange(next)}
              >
                {TEMPLATE_SORTS.map((option) => (
                  <DropdownMenuRadioItem key={option} value={option} className={ROW}>
                    {TEMPLATE_SORT_LABELS[option]}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </>
          )}
          {strip && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuCheckboxItem
                checked={strip.open}
                onCheckedChange={(next) => strip.onChange(next === true)}
                className={ROW}
              >
                Шаблоны смен над расписанием
              </DropdownMenuCheckboxItem>
            </>
          )}
          <DropdownMenuSeparator />
          {items(ROW)}
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog}
    </>
  );
}
