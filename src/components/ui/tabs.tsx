"use client"

import * as React from "react"
import * as TabsPrimitive from "@radix-ui/react-tabs"

import { cn } from "@/lib/utils"
import {
  useSsrSafeTabsContentIds,
  useSsrSafeTabsTriggerIds,
} from "@/hooks/use-hydrated"

const Tabs = TabsPrimitive.Root

const TabsList = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.List>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.List>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.List
    ref={ref}
    className={cn(
      // Ряд вкладок с линией снизу; активная вкладка — подчёркивание 2px цвета foreground (DS «Вкладки»).
      "inline-flex items-center gap-0 border-b border-border w-full",
      className
    )}
    {...props}
  />
))
TabsList.displayName = TabsPrimitive.List.displayName

/** Shared strip for profile/editor pages, including overflow on phones. */
const ProfileTabsList = React.forwardRef<
  React.ElementRef<typeof TabsList>,
  React.ComponentPropsWithoutRef<typeof TabsList>
>(({ className, ...props }, ref) => (
  <TabsList
    ref={ref}
    className={cn(
      "justify-start overflow-x-auto [&>button]:shrink-0 [&>button:first-child]:ml-auto [&>button:last-child]:mr-auto",
      // В широкой карточке (`ProfilePageFrame layout="wide"`) вкладки
      // прижаты влево, как панель у страниц-списков.
      "[[data-profile-layout=wide]_&>button:first-child]:ml-0 [[data-profile-layout=wide]_&>button:last-child]:mr-0",
      // Нижняя линия — внутренняя тень, а не рамка, и вкладки не сдвигаются
      // на неё `-mb-px`. Иначе содержимое выше строки на 1px, и прокручиваемая
      // строка показывает вертикальную полосу прокрутки. Подчёркивание
      // активной вкладки рисуется поверх тени.
      "border-b-0 shadow-[inset_0_-1px_0_hsl(var(--border))] [&>button]:mb-0",
      className,
    )}
    {...props}
  />
));
ProfileTabsList.displayName = "ProfileTabsList";

/**
 * `id` и `aria-controls` не уходят в SSR-разметку — атрибуты
 * дорисовываются после гидратации. Почему так — см.
 * useSsrSafeTabsTriggerIds в `src/hooks/use-hydrated.ts`.
 */
const TabsTrigger = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Trigger
    ref={ref}
    className={cn(
      "inline-flex items-center justify-center whitespace-nowrap px-4 py-2.5 text-[14px] font-medium",
      "text-muted-foreground hover:text-foreground transition-colors",
      "border-b-2 border-transparent -mb-px",
      // inset: строка вкладок с overflow-x-auto обрезает внешнее кольцо
      // сверху и снизу, оставляя две синие черты по бокам вкладки.
      "rounded-t-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
      "disabled:pointer-events-none disabled:opacity-50",
      "data-[state=active]:text-foreground data-[state=active]:border-foreground",
      className
    )}
    {...useSsrSafeTabsTriggerIds()}
    {...props}
  />
))
TabsTrigger.displayName = TabsPrimitive.Trigger.displayName

/** Пара к TabsTrigger: `id` и `aria-labelledby` — тоже после гидратации. */
const TabsContent = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Content>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Content
    ref={ref}
    className={cn(
      "mt-6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md",
      className
    )}
    {...useSsrSafeTabsContentIds()}
    {...props}
  />
))
TabsContent.displayName = TabsPrimitive.Content.displayName

export { Tabs, TabsList, ProfileTabsList, TabsTrigger, TabsContent };
