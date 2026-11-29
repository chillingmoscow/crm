"use client";

/**
 * EditDrawer — стандартизованный right-side drawer по правилу Sheerly DS:
 * 520px wide, без скругления, header/body/footer слоты.
 *
 * Используется для создания/редактирования сущностей (Новая должность,
 * Новый зал и т.д.). Для confirmation/destructive — берите Dialog (Modal).
 *
 * Реализация обходит обёртку <SheetContent> из shadcn — её авто-X в
 * правом верхнем углу дублировал бы наш header X (см. PR #27 фидбек).
 *
 * См. правила в `docs/design-system.md` § Overlays.
 */

import * as React from "react";
import * as SheetPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import {
  Sheet,
  SheetTitle,
  SheetDescription,
  SheetClose,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { overlayClass } from "@/lib/overlay-classes";
import { focusOverlayContent } from "@/lib/overlay-focus";

interface EditDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Обычно строка; узел — когда название само кнопка (имя гостя в мини-карточке резерва). */
  title: React.ReactNode;
  description?: string;
  titleAccessory?: React.ReactNode;
  /** Действия в шапке слева от крестика: обычно меню «⋯» карточки. */
  headerActions?: React.ReactNode;
  children: React.ReactNode;
  /** Footer slot — typically <Button variant="outline">Отмена</Button> + <Button>Сохранить</Button> */
  footer?: React.ReactNode;
  className?: string;
  /** Focus the panel instead of auto-highlighting the first control. */
  focusContentOnOpen?: boolean;
  /** Под заголовком в шапке: шаги мастера («Гость → Когда → Стол → Детали»). */
  headerBottom?: React.ReactNode;
  /** Слева от заголовка: аватар человека (карточка гостя в «Зале»). */
  titleLeading?: React.ReactNode;
  /** Строка под подзаголовком, вплотную к нему. */
  headerMeta?: React.ReactNode;
  /** Esc: `preventDefault()` оставляет панель открытой (Esc закрыл раскрытый список внутри). */
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
}

export function EditDrawer({
  open,
  onOpenChange,
  title,
  description,
  titleAccessory,
  headerActions,
  children,
  footer,
  className,
  focusContentOnOpen = true,
  headerBottom,
  titleLeading,
  headerMeta,
  onEscapeKeyDown,
}: EditDrawerProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetPrimitive.Portal>
        <SheetPrimitive.Overlay className={overlayClass} />
        <SheetPrimitive.Content
          tabIndex={-1}
          {...(!description ? { "aria-describedby": undefined } : {})}
          onOpenAutoFocus={focusContentOnOpen ? focusOverlayContent : undefined}
          onEscapeKeyDown={onEscapeKeyDown}
          className={cn(
            // Выезд справа — .motion-sheet (globals.css, docs/motion.md).
            "fixed inset-y-0 right-0 z-50 h-full bg-background shadow-lg outline-none motion-sheet",
            "border-l flex flex-col w-full sm:max-w-[520px]",
            className,
          )}
        >
          {/* Header — bordered bottom, padding [20,24] */}
          <div className="px-6 py-5 border-b border-border">
            <div className="flex items-start justify-between gap-2">
              {titleLeading && <div className="shrink-0">{titleLeading}</div>}
              <div className={cn("flex flex-col gap-1 min-w-0", titleLeading && "flex-1 pl-1")}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <SheetTitle className="text-[18px] font-semibold tracking-tight leading-tight">{title}</SheetTitle>
                  {titleAccessory}
                </div>
                {description && (
                  <SheetDescription className="text-[13px] text-muted-foreground leading-relaxed">
                    {description}
                  </SheetDescription>
                )}
                {headerMeta && <div className="mt-0.5">{headerMeta}</div>}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {headerActions}
                <SheetClose
                  className="touch-target flex items-center justify-center size-8 rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-colors shrink-0"
                  aria-label="Закрыть"
                >
                  <X className="w-[18px] h-[18px]" />
                </SheetClose>
              </div>
            </div>
            {headerBottom && <div className="mt-4">{headerBottom}</div>}
          </div>

          {/* Body — padding 24, vertical gap 20, scrollable */}
          <div className="flex-1 overflow-y-auto px-6 py-6 flex flex-col gap-5">
            {children}
          </div>

          {/* Footer — bordered top, padding [16,24], right-aligned actions */}
          {footer && (
            <div className="flex items-center justify-end gap-2 px-6 py-4 border-t border-border">
              {footer}
            </div>
          )}
        </SheetPrimitive.Content>
      </SheetPrimitive.Portal>
    </Sheet>
  );
}
