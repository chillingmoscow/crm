import type { TaskDefinition } from "@/lib/schedule/tasks";

export type TaskStatus = "Работает" | "Не настроена" | "Черновик";

/** Секция карточки задачи, где заполняют недостающее. */
export type TaskSection = "checklist" | "assignment" | "recurrence";

type SetupFields = Pick<
  TaskDefinition,
  "template_id" | "recurrence" | "items" | "review_mode"
> &
  Partial<Pick<TaskDefinition, "kind" | "count_config">>;

/**
 * Чего не хватает, чтобы задачу можно было включить, и в какой секции
 * карточки это задают. Чек-лист нужен только задаче с приёмкой: управляющему надо, что
 * проверять. Без приёмки сотрудник читает инструкцию и отмечает выполнение.
 * Взвешиванию вместо чек-листа нужны склад и позиции (та же секция).
 */
export function taskSetupParts(t: SetupFields): { label: string; section: TaskSection }[] {
  return [
    t.kind === "stock_count"
      ? !t.count_config && { label: "склада и позиций", section: "checklist" }
      : t.review_mode === "manager" &&
        !t.items.some((i) => i.kind !== "info") && {
          label: "пунктов чек-листа",
          section: "checklist",
        },
    !t.template_id && { label: "шаблона смены", section: "assignment" },
    !t.recurrence && { label: "повтора", section: "recurrence" },
  ].filter(Boolean) as { label: string; section: TaskSection }[];
}

/** Чего не хватает, чтобы задачу можно было включить. */
export function taskMissing(t: SetupFields): string[] {
  return taskSetupParts(t).map((part) => part.label);
}

/** Статус задачи — один для списка и карточки. */
export function taskStatus(
  t: SetupFields & Pick<TaskDefinition, "enabled">,
): TaskStatus {
  return t.enabled ? "Работает" : taskMissing(t).length ? "Не настроена" : "Черновик";
}

export function taskStatusTone(status: TaskStatus) {
  return status === "Работает"
    ? "success"
    : status === "Не настроена"
      ? "warning"
      : "neutral";
}
