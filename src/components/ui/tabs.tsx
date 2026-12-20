"use client"

import * as React from "react"
import * as TabsPrimitive from "@radix-ui/react-tabs"

import { cn } from "@/lib/utils"
import {
  useSsrSafeTabsContentIds,
  useSsrSafeTabsTriggerIds,
} from "@/hooks/use-hydrated"

const Tabs = TabsPrimitive.Root

/**
 * Прокручиваемый ряд вкладок (телефон): полосы прокрутки скрыты, и обрезанная
 * у края вкладка («Начисления и удержан…») не говорила, что ряд листается.
 * Пока за краем есть вкладки, у ряда стоит `data-scroll-start` / `data-scroll-end`
 * — край затухает (globals.css, «Ряд вкладок»). Выбранная вкладка, в том числе
 * открытая по адресу, прокручивается в видимую часть ряда. Атрибуты пишутся
 * прямо в DOM — без перерисовки React на каждый сдвиг.
 */
function useTabStripScroll(node: HTMLElement | null) {
  React.useEffect(() => {
    if (!node) return
    const sync = () => {
      reveal(false)
      const max = node.scrollWidth - node.clientWidth
      node.toggleAttribute("data-scroll-start", max > 1 && node.scrollLeft > 1)
      node.toggleAttribute("data-scroll-end", max > 1 && node.scrollLeft < max - 1)
    }
    // Последняя выбранная вкладка: прокручиваем только при смене выбора, а не на
    // любую смену data-state (её меняют и подсказки на тех же кнопках).
    let shown: HTMLElement | null = null
    const reveal = (smooth: boolean) => {
      const active = node.querySelector<HTMLElement>('[role="tab"][data-state="active"]')
      if (!active || active === shown) return
      // Ряд пока помещается — запомним позже, когда он перестанет помещаться
      // (подписи с числами пришли) и выбранную надо будет показать.
      if (node.scrollWidth <= node.clientWidth) return
      shown = active
      // Не scrollIntoView: он прокрутил бы и страницу, если ряд вне экрана.
      const pad = 24
      const box = active.getBoundingClientRect()
      const left = box.left - node.getBoundingClientRect().left + node.scrollLeft
      const right = left + box.width
      let target = node.scrollLeft
      if (left - pad < node.scrollLeft) target = left - pad
      else if (right + pad > node.scrollLeft + node.clientWidth) target = right + pad - node.clientWidth
      if (target !== node.scrollLeft) node.scrollTo({ left: Math.max(0, target), behavior: smooth ? "smooth" : "auto" })
    }
    sync()
    node.addEventListener("scroll", sync, { passive: true })
    // Ширина ряда меняется и без смены его размера: подписи вкладок с числами
    // приходят позже («Все (0)» → «Все (4 350)»), шрифт догружается. Поэтому
    // следим и за каждой вкладкой, и за текстом внутри ряда.
    const resize = new ResizeObserver(sync)
    const observeAll = () => {
      resize.disconnect()
      resize.observe(node)
      for (const child of Array.from(node.children)) resize.observe(child)
    }
    observeAll()
    const changes = new MutationObserver((records) => {
      if (records.some((r) => r.type === "childList")) observeAll()
      if (records.some((r) => r.type !== "attributes")) sync()
      if (records.some((r) => r.type === "attributes")) reveal(true)
    })
    changes.observe(node, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["data-state"] })
    return () => {
      node.removeEventListener("scroll", sync)
      resize.disconnect()
      changes.disconnect()
    }
  }, [node])
}

const TabsList = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.List>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.List>
>(({ className, ...props }, ref) => {
  const [node, setNode] = React.useState<HTMLDivElement | null>(null)
  useTabStripScroll(node)
  const setRef = React.useCallback(
    (el: HTMLDivElement | null) => {
      setNode(el)
      if (typeof ref === "function") ref(el)
      else if (ref) ref.current = el
    },
    [ref],
  )
  return (
    <TabsPrimitive.List
      ref={setRef}
      className={cn(
        // Ряд вкладок с линией снизу; активная вкладка — подчёркивание 2px цвета foreground (DS «Вкладки»).
        "inline-flex items-center gap-0 border-b border-border w-full",
        className
      )}
      {...props}
    />
  )
})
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
      // В карточке сущности (`data-card-layout`, card-layout.tsx) вкладки прижаты влево.
      "[[data-card-layout]_&>button:first-child]:ml-0 [[data-card-layout]_&>button:last-child]:mr-0",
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
