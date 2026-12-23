"use client";

import { useRef, useState } from "react";
import dynamic from "next/dynamic";

import { StatusBadge } from "@/components/ui/status-badge";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { useExitValue } from "@/hooks/use-exit-value";
import { cn } from "@/lib/utils";
import { OFFLINE_ACTION_TIP } from "@/lib/workstation/offline";
import type { ActionResult } from "@/lib/actions/result";
import { taskStatus } from "@/lib/schedule/tasks";
import { HOME_BLOCK_META } from "@/lib/workstation/home-blocks";
import { taskWhen } from "@/lib/workstation/home-tasks";
import { BLOCK_SECTIONS } from "@/lib/workstation/pulse";

import { BlockEmpty } from "../../dashboard/_components/section";
import { STATUS_TONE } from "../../schedule/_components/task-list-view";
import { refreshTasksBlock } from "../actions";
import type { TasksBlockData } from "../data";
import { BlockFrame, useBlockData } from "./block-frame";
import { useRowFlash } from "./use-row-flash";

// Отчёт задачи тяжёлый (чек-лист, фото, инструкция) — грузится по первому нажатию.
const TaskReport = dynamic(() => import("../../schedule/tasks/tasks-client").then((m) => m.TaskReport), {
  loading: () => (
    <div
      role="status"
      aria-label="Загрузка отчёта задачи"
      className="h-72 w-full animate-pulse rounded-xl bg-muted motion-reduce:animate-none"
    />
  ),
});

/**
 * «Задачи на сегодня»: «Готово N из M» с полоской, строки — название, кто
 * отвечает, срок, статус. Нажатие открывает отчёт задачи в панели: там
 * «Принять» и «Вернуть» (право `schedule.review` в наборе станции).
 */
export function TasksBlock({ initial, className }: { initial: ActionResult<TasksBlockData>; className?: string }) {
  const state = useBlockData(initial, refreshTasksBlock, BLOCK_SECTIONS.tasks, "tasks");
  const flash = useRowFlash(state.data?.rows, taskKey, taskSignature);
  const [openId, setOpenId] = useState<string | null>(null);
  const shownId = useExitValue(openId);
  const shown = shownId ? (state.data?.rows.find((o) => o.id === shownId) ?? null) : null;
  // Крестик, фон и Esc закрывают отчёт через его проверку несохранённого (замечания к возврату).
  const closeReport = useRef<(() => void) | null>(null);

  return (
    <>
      <BlockFrame
        title={HOME_BLOCK_META.tasks.title}
        what="задачи"
        link={{ href: "/schedule?view=tasks", label: "Все задачи" }}
        state={state}
        className={cn("flex flex-col", className)}
      >
        {(data) => {
          if (data.total === 0) return <BlockEmpty>Задач на сегодня нет</BlockEmpty>;
          const pct = Math.round((data.done / data.total) * 100);
          return (
            <>
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>
                  Готово {data.done} из {data.total}
                </span>
                <span className="tabular-nums">{pct}%</span>
              </div>
              <div
                role="progressbar"
                aria-label="Готово задач"
                aria-valuemin={0}
                aria-valuemax={data.total}
                aria-valuenow={data.done}
                className="mb-3 mt-1.5 h-1.5 overflow-hidden rounded-full bg-brand/[0.12]"
              >
                <div
                  className="h-full rounded-full bg-brand transition-[width] duration-500 ease-[var(--ease-soft)]"
                  style={{ width: `${pct}%` }}
                />
              </div>
              <ul className="-mx-2 -mb-1.5 max-h-[272px] min-h-0 overflow-y-auto pb-1.5">
                {data.rows.map((o, i) => {
                  const when = taskWhen(o, data.timezone);
                  const sub = [o.employee_name || "Без сотрудника", when].filter(Boolean).join(" · ");
                  return (
                    <li
                      key={o.id}
                      className={cn("table-row-in rounded-md", flash.has(o.id) && "row-flash")}
                      style={{ animationDelay: `${Math.min(i, 15) * 40}ms` }}
                    >
                      {/* Без связи задачу не открыть: приёмка и отчёт меняют данные. */}
                      <button
                        type="button"
                        // Не disabled: подсказка должна всплывать (у disabled-кнопки нет событий мыши).
                        aria-disabled={state.offline || undefined}
                        data-tip={state.offline ? OFFLINE_ACTION_TIP : undefined}
                        onClick={() => {
                          if (!state.offline) setOpenId(o.id);
                        }}
                        className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left outline-none transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-default aria-disabled:hover:bg-transparent"
                      >
                        {/* Не хватает имени 8.5rem рядом со статусом — статус уходит под имя. */}
                        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
                          <span className="min-w-0 flex-[1_1_8.5rem]">
                            <span className="line-clamp-2 break-words text-sm font-medium">{o.snapshot?.name ?? "Задача"}</span>
                            <span className="block break-words text-xs text-muted-foreground">{sub}</span>
                          </span>
                          <StatusBadge tone={STATUS_TONE[o.status]} className="shrink-0">
                            {taskStatus[o.status]}
                          </StatusBadge>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          );
        }}
      </BlockFrame>
      {shown && state.data ? (
        <EditDrawer
          open={openId !== null}
          onOpenChange={(open) => {
            if (open) return;
            if (closeReport.current) closeReport.current();
            else setOpenId(null);
          }}
          title={shown.snapshot?.name ?? "Задача"}
          description={`${shown.planned ? "План" : taskStatus[shown.status]} · ${shown.employee_name || "Без сотрудника"}`}
        >
          <TaskReport
            key={shown.id}
            embedded
            closeRef={closeReport}
            occurrence={shown}
            data={state.data}
            onClose={() => setOpenId(null)}
            onSaved={state.retry}
          />
        </EditDrawer>
      ) : null}
    </>
  );
}

// Подсветка изменённых строк: статус (сдана, принята, возвращена), кто отвечает, название.
type TaskRow = TasksBlockData["rows"][number];
const taskKey = (o: TaskRow) => o.id;
const taskSignature = (o: TaskRow) => [o.status, o.employee_name ?? "", o.snapshot?.name ?? ""].join("|");
