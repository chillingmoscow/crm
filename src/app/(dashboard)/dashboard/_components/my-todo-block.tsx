import Link from "next/link";
import { Cake, Camera, ChevronRight, HeartPulse, MessagesSquare, Phone, Send } from "lucide-react";

import { loadMyTodos } from "@/lib/home/my-todo";
import type { MyTodo } from "@/lib/home/my-todo-text";
import { cn } from "@/lib/utils";

import { HomeSection } from "./section";

const ICONS = { avatar: Camera, birth_date: Cake, phone: Phone, telegram_id: Send, medical: HeartPulse, chats: MessagesSquare };

/**
 * Что сотруднику нужно сделать: незаполненный профиль и медкнижка. Нечего —
 * блока нет; ошибка чтения главную не ломает.
 */
export async function MyTodoBlock() {
  let todos: MyTodo[];
  try {
    todos = await loadMyTodos();
  } catch (error) {
    console.error("[home] my todos:", error);
    return null;
  }
  if (!todos.length) return null;
  return (
    <HomeSection title="Что нужно сделать">
      <ul className="-mx-2">
        {todos.map((todo) => {
          const Icon = ICONS[todo.key];
          const row = (
            <>
              <span
                className={cn(
                  "grid size-9 shrink-0 place-items-center rounded-md",
                  todo.tone === "danger"
                    ? "bg-red-500/10 text-red-700 dark:text-red-400"
                    : "bg-muted text-muted-foreground",
                )}
              >
                <Icon className="size-4" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">{todo.title}</span>
                <span className="block text-xs text-muted-foreground">{todo.detail}</span>
              </span>
            </>
          );
          return (
            <li key={todo.key}>
              {todo.href ? (
                <Link href={todo.href} className="flex items-center gap-3 rounded-md px-2 py-2 hover:bg-muted/60">
                  {row}
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                </Link>
              ) : (
                <div className="flex items-center gap-3 px-2 py-2">{row}</div>
              )}
            </li>
          );
        })}
      </ul>
    </HomeSection>
  );
}
