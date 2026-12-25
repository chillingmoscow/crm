import Link from "next/link";
import {
  AlertCircle,
  Banknote,
  CalendarX2,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  ClipboardList,
  CookingPot,
  HeartPulse,
  ClockAlert,
  KeyRound,
  Landmark,
  MessageCircle,
  MessageSquareReply,
  PackageMinus,
  PackageOpen,
  Truck,
  RefreshCw,
  UserPlus,
  Users,
  type LucideIcon,
} from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import { getAttentionItems, type AttentionKind } from "@/lib/home/attention";
import { cn } from "@/lib/utils";

import { HomeSection } from "./section";

const ICON: Record<AttentionKind, LucideIcon> = {
  quickresto_sync: RefreshCw,
  bank_statements: Landmark,
  finance_inbox: AlertCircle,
  unassigned_shifts: CalendarX2,
  attendance: ClipboardCheck,
  shiftless_marks: ClockAlert,
  payroll_comments: MessageSquareReply,
  candidates: UserPlus,
  inventory_acts: ClipboardList,
  stock_writeoffs: PackageMinus,
  stock_cooking: CookingPot,
  stock_processing: PackageOpen,
  stock_supplies: Truck,
  writeoff_payers: Users,
  payout_plan: Banknote,
  medical_books: HeartPulse,
  station_pins: KeyRound,
  telegram_chats: MessageCircle,
};

/** Что не удалось проверить — словами, без технических названий. */
const FAILED_LABEL: Record<AttentionKind, string> = {
  quickresto_sync: "синхронизацию с Quick Resto",
  bank_statements: "банковские выписки",
  finance_inbox: "платежи на разбор",
  unassigned_shifts: "смены без сотрудника",
  attendance: "отметки",
  shiftless_marks: "отметки без смены",
  payroll_comments: "комментарии к начислениям и удержаниям",
  candidates: "анкеты кандидатов",
  inventory_acts: "акты инвентаризации",
  stock_writeoffs: "акты списаний",
  stock_cooking: "акты приготовлений",
  stock_processing: "акты переработки",
  stock_supplies: "приходные накладные",
  writeoff_payers: "плательщики списаний",
  payout_plan: "план выплат",
  medical_books: "медкнижки",
  station_pins: "ПИНы для рабочей станции",
  telegram_chats: "рабочие чаты сотрудников",
};

/**
 * «Требует внимания»: одна очередь дел из разных разделов, вся строка — ссылка туда, где
 * дело решается; справа подпись действия, на телефоне — стрелка. Просроченное и то, что
 * мешает работать, — первым и с красным значком, остальное серым. Пустая очередь — спокойное «Всё в порядке».
 * Источник, который не ответил, не прячется молча: под очередью строка
 * «Не удалось проверить: …», чтобы пустота не выдавала себя за порядок.
 * `hideEmpty` — у сотрудника: дел заведения нет, и блока нет.
 */
export async function AttentionBlock({ hideEmpty = false }: { hideEmpty?: boolean }) {
  const { items, failed } = await getAttentionItems();
  if (hideEmpty && items.length === 0 && failed.length === 0) return null;
  return (
    <HomeSection title={items.length ? `Требует внимания · ${items.length}` : "Требует внимания"}>
      {items.length ? (
        <ul className="-mx-2 -my-1 divide-y">
          {items.map((item, i) => {
            const Icon = ICON[item.kind];
            return (
              <li
                key={item.kind}
                className="table-row-in"
                style={{ animationDelay: `${i * 40}ms` }}
              >
                <Link
                  href={item.href}
                  className="group/row flex items-center gap-3 rounded-md px-2 py-3 transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <span
                    className={cn(
                      "grid size-9 shrink-0 place-items-center rounded-md",
                      item.urgent ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground",
                    )}
                  >
                    <Icon className="size-4" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">
                      {/* Цвет значка скринридеру не виден. */}
                      {item.urgent ? <span className="sr-only">Срочно: </span> : null}
                      {item.title}
                    </span>
                    {item.detail ? (
                      <span className="block text-xs text-muted-foreground">{item.detail}</span>
                    ) : null}
                  </span>
                  {/* Вид кнопки, но не кнопка: нажимается вся строка. */}
                  <span
                    className={cn(
                      buttonVariants({ variant: "outline", size: "sm" }),
                      "hidden shrink-0 group-hover/row:bg-accent sm:inline-flex",
                    )}
                  >
                    {item.action}
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground sm:hidden" aria-hidden />
                </Link>
              </li>
            );
          })}
        </ul>
      ) : failed.length ? null : (
        <div className="flex items-center gap-3 py-2">
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="size-5" aria-hidden />
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-medium">Всё в порядке</span>
            <span className="block text-xs text-muted-foreground">Срочных дел нет</span>
          </span>
        </div>
      )}
      {failed.length ? (
        <p role="status" className={cn("text-xs text-muted-foreground", items.length && "mt-4")}>
          Не удалось проверить: {failed.map((kind) => FAILED_LABEL[kind]).join(", ")}. Обновите страницу позже.
        </p>
      ) : null}
    </HomeSection>
  );
}
