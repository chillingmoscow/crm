"use client";
import { CardBody } from "@/components/shared/card-layout";
import {
  cloneElement,
  isValidElement,
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
} from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { Camera, Check as CheckIcon, ListChecks, Loader2, Scale, Send, Trash2, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fileLabelFocusClass } from "@/components/ui/field-styles";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { DatePicker } from "@/components/ui/date-picker";
import { TimePicker } from "@/components/ui/time-picker";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  ProfileSection,
  ProfileSectionAddButton,
} from "@/components/shared/profile-section";
import { ProfileHeader } from "@/components/shared/profile-header";
import { ProfileDangerAction } from "@/components/shared/profile-danger-zone";
import { SaveBar } from "@/components/shared/save-bar";
import { ConfirmDialog, useConfirm } from "@/components/shared/confirm-dialog";
import { StatusBadge } from "@/components/ui/status-badge";
import {
  TaskHeaderActions,
  TaskPageTitle,
} from "../_components/task-header-actions";
import { CountConfigEditor, countConfigProblem } from "./count-config-editor";
import { InstructionPagePicker, InstructionBody } from "./instruction-page";
import { TaskList } from "./task-list";
import { DeleteTaskDialog } from "./delete-task-dialog";
import {
  taskSetupParts,
  taskStatus as definitionStatus,
  taskStatusTone,
  type TaskSection,
} from "./task-status";
import { toast } from "sonner";
import type { Answer, ChecklistItem } from "@/lib/schedule/types";
import { dayLabel } from "@/lib/schedule/utils";
import { countRu } from "@/lib/format/plural";
import { formatDayMonthTime } from "@/lib/format/date";
import { AmountInput } from "@/components/finance/amount-input";
import { amountsError, isAmountInvalid } from "@/lib/format/amount-expression";
import {
  missingItems,
  taskStatus,
  type TaskData,
  type TaskDefinition,
  type TaskInput,
  type TaskOccurrence,
} from "@/lib/schedule/tasks";
import {
  loadTasks,
  saveTask,
  taskRunCommand,
  uploadTaskPhoto,
  taskPhotoUrl,
  taskHistory,
  retryTaskMessage,
  confirmTaskMessage,
} from "./actions";
import { unwrapAction } from "@/lib/actions/result";
import { flushAllPendingSaves } from "@/lib/knowledge/pending-saves";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { Disclosure } from "@/components/shared/disclosure";

const actionLabels: Record<string, string> = {
  "definition.created": "Создан шаблон задачи",
  "definition.updated": "Изменён шаблон задачи",
  "definition.save": "Изменён шаблон задачи",
  "assignment.created": "Создано задание",
  "assignment.changed": "Изменено назначение",
  "assignment.deadline_extended": "Продлён срок задания",
  "settings.save": "Изменены настройки",
  "run.save": "Сохранён отчёт",
  "run.submit": "Отчёт сдан",
  "run.approve": "Выполнение принято",
  "run.return": "Отчёт возвращён",
  "result.settled": "Результат учтён",
  "message.retry": "Сообщение отправлено ещё раз",
  "message.confirmed": "Отмечено, что сообщение дошло",
};
function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      {isValidElement<{ id?: string }>(children)
        ? cloneElement(children, { id })
        : children}
    </div>
  );
}
function Check({
  checked,
  onChange,
  children,
  disabled = false,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  children: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-sm">
      <Checkbox
        className="mt-0.5 shrink-0"
        checked={checked}
        disabled={disabled}
        onCheckedChange={(value) => onChange(value === true)}
      />
      <span>{children}</span>
    </label>
  );
}
function TaskSelect({
  id,
  label,
  value,
  onChange,
  options,
  disabled,
}: {
  id?: string;
  label?: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  disabled?: boolean;
}) {
  return (
    <Select
      value={value || "__none"}
      onValueChange={(next) => onChange(next === "__none" ? "" : next)}
      disabled={disabled}
    >
      <SelectTrigger id={id} aria-label={label} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value || "__none"}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
function SwitchRow({
  label,
  description,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-5">
      <div className="space-y-1">
        <Label
          htmlFor={id}
          className="cursor-pointer text-sm font-medium leading-5"
        >
          {label}
        </Label>
        {description && (
          <p className="text-[13px] leading-snug text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={onChange}
        disabled={disabled}
        className="mt-0.5 shrink-0"
      />
    </div>
  );
}
function newItem(kind: ChecklistItem["kind"] = "check"): ChecklistItem {
  return {
    id: crypto.randomUUID(),
    title: "",
    hint: "",
    kind,
    required: kind !== "info",
    parent_id: null,
    min: null,
    max: null,
    unit: "",
    max_length: 2000,
  };
}
function ChecklistText({
  value,
  onChange,
  ...props
}: React.ComponentProps<typeof Textarea>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const focusOnMount = props.autoFocus;
  // Новый пункт появляется в конце списка, а внизу экрана его закрывает
  // полоса сохранения: ставим поле в середину экрана.
  useEffect(() => {
    if (focusOnMount) ref.current?.scrollIntoView({ block: "center" });
  }, [focusOnMount]);
  useLayoutEffect(() => {
    const field = ref.current;
    if (!field) return;
    const resize = () => {
      field.style.height = "0px";
      field.style.height = `${field.scrollHeight + field.offsetHeight - field.clientHeight}px`;
    };
    resize();
    const observer = new ResizeObserver(() => {
      if (field.clientWidth !== width) {
        width = field.clientWidth;
        resize();
      }
    });
    let width = field.clientWidth;
    observer.observe(field);
    return () => observer.disconnect();
  }, [value]);
  return (
    <Textarea
      {...props}
      ref={ref}
      value={value}
      onChange={onChange}
      rows={1}
      className="min-h-9 overflow-hidden py-2 leading-5"
    />
  );
}
export function TaskScreen({
  title,
  description,
  onBack,
  actions,
  children,
  dirty = false,
  busy = false,
  backLabel = "К задачам",
  backHref = "/schedule/tasks",
  showFooterActions = true,
  aside,
  embedded = false,
  closeRef,
}: {
  title: string;
  /**
   * Экран внутри панели (главная станции): заголовок и подзаголовок — в шапке
   * панели, поэтому без крошек и строки описания.
   */
  embedded?: boolean;
  /**
   * Закрыть экран снаружи (крестик, фон, Esc панели) через ту же проверку,
   * что и «Назад»: с несохранёнными изменениями — «Не сохранять изменения?».
   */
  closeRef?: React.MutableRefObject<(() => void) | null>;
  backLabel?: string;
  backHref?: string;
  showFooterActions?: boolean;
  /** Боковая панель «Сводка» (инструкция и история в отчёте). */
  aside?: React.ReactNode;
  description?: string;
  onBack: () => void;
  actions?: React.ReactNode;
  children: React.ReactNode;
  dirty?: boolean;
  busy?: boolean;
}) {
  const [confirmExit, setConfirmExit] = useState(false);
  const [exitHref, setExitHref] = useState<string | null>(null);
  const router = useRouter();
  const screen = useRef<HTMLElement>(null);
  useEffect(() => {
    if ((screen.current?.getBoundingClientRect().top ?? 0) < 0)
      screen.current?.scrollIntoView({ block: "start" });
    screen.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => {
      if (dirty) event.preventDefault();
    };
    const guardLink = (event: MouseEvent) => {
      if (
        !dirty ||
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const anchor =
        event.target instanceof Element
          ? event.target.closest<HTMLAnchorElement>("a[href]")
          : null;
      if (
        !anchor ||
        anchor.target === "_blank" ||
        anchor.hasAttribute("download")
      )
        return;
      const url = new URL(anchor.href);
      if (
        url.origin !== window.location.origin ||
        url.href === window.location.href
      )
        return;
      // Путь вида «//host/…» router.push понял бы как адрес другого сайта:
      // перехватываем только обычные пути внутри приложения.
      const path = url.pathname + url.search + url.hash;
      if (!/^\/(?!\/)/.test(path)) return;
      event.preventDefault();
      event.stopPropagation();
      setExitHref(path);
      setConfirmExit(true);
    };
    window.addEventListener("beforeunload", guard);
    document.addEventListener("click", guardLink, true);
    return () => {
      window.removeEventListener("beforeunload", guard);
      document.removeEventListener("click", guardLink, true);
    };
  }, [dirty]);
  const requestBack = () => {
    if (busy) return;
    setExitHref(null);
    if (dirty) setConfirmExit(true);
    else onBack();
  };
  useEffect(() => {
    if (!closeRef) return;
    closeRef.current = requestBack;
    return () => {
      closeRef.current = null;
    };
  });
  return (
    <section
      ref={screen}
      tabIndex={-1}
      data-card-layout="sidebar"
      className="w-full space-y-6 outline-none"
    >
      <TaskPageTitle title={title} />
      <TaskHeaderActions>{actions}</TaskHeaderActions>
      {!embedded && <Breadcrumbs
        items={[
          { label: "График работы" },
          {
            label: backLabel === "К расписанию" ? "Расписание" : "Задачи",
            href: backHref,
            onClick: (event) => {
              event.preventDefault();
              requestBack();
            },
          },
          { label: title },
        ]}
      />}
      <CardBody aside={aside}>
        {description && !embedded && (
          <p className="text-sm leading-relaxed text-muted-foreground">
            {description}
          </p>
        )}
        {children}
        {showFooterActions && actions && (
          <div className="flex flex-wrap justify-end gap-2 pb-3">{actions}</div>
        )}
      </CardBody>
      {/* Тот же текст, что у общего useLeaveGuard: один вопрос на весь продукт. */}
      <ConfirmDialog
        icon={Undo2}
        cancelLabel="Продолжить редактирование"
        open={confirmExit}
        onOpenChange={setConfirmExit}
        title="Не сохранять изменения?"
        description="Несохранённые изменения будут потеряны."
        confirmLabel="Уйти без сохранения"
        destructive
        onConfirm={() => (exitHref ? router.push(exitHref) : onBack())}
      />
    </section>
  );
}

export function TasksClient({
  initial,
  active = true,
}: {
  initial: TaskData;
  active?: boolean;
}) {
  const [data, setData] = useState(initial);
  const [editor, setEditor] = useState<TaskDefinition | "new" | null>(null);
  const wasActive = useRef(active);
  useEffect(() => {
    const returning = active && !wasActive.current;
    wasActive.current = active;
    if (!returning) return;
    let alive = true;
    loadTasks()
      .then(unwrapAction)
      .then((next) => {
        if (alive) setData(next);
      })
      .catch(() => {
        if (alive) toast.error("Не удалось обновить задачи");
      });
    return () => {
      alive = false;
    };
  }, [active]);
  const manage = data.permissions.includes("schedule.checklist_edit"),
    create = data.permissions.includes("schedule.checklist_create");
  const refresh = async () => {
    const next = unwrapAction(await loadTasks());
    setData(next);
    return next;
  };
    return (
    <>
      <div hidden={!!editor} className="space-y-4">
        <TaskPageTitle title={null} />
        <TaskList
          data={data}
          onOpen={setEditor}
          onCreate={create ? () => setEditor("new") : undefined}
          onRefresh={refresh}
          notice={
            manage ? (
              <TaskMessageErrors
                messages={data.messages}
                today={data.today}
                onSaved={async () => {
                  await refresh();
                }}
              />
            ) : null
          }
        />
    </div>
      {editor ? (
        <DefinitionEditor
          task={editor}
          data={data}
          editable={editor === "new" ? create : manage}
          onClose={() => setEditor(null)}
          onSaved={async () => {
            await refresh();
            setEditor(null);
          }}
        />
      ) : null}
    </>
  );
}

/**
 * Чего не хватает задаче — прямо под статусом, а не в подсказке при
 * наведении: иначе «Не настроена» выглядит как сбой после сохранения.
 * Каждая часть прокручивает карточку к секции, где её заполняют.
 */
function TaskSetupHint({
  task,
}: {
  task: TaskDefinition;
}) {
  const parts = taskSetupParts(task);
  const link = (label: string, section: TaskSection) => (
    <button
      key={label}
      type="button"
      className="text-brand hover:underline"
      onClick={() => openSection(section)}
    >
      {label}
    </button>
  );
  return (
    <span className="text-sm text-muted-foreground">
      {parts.length ? (
        <>
          Не хватает:{" "}
          {parts.map((part, i) => (
            <span key={part.label}>
              {i > 0 && ", "}
              {link(part.label, part.section)}
            </span>
          ))}
        </>
      ) : (
        <>Не назначается сотрудникам. Включите {link("автоматическое назначение", "recurrence")}</>
      )}
    </span>
  );
}

const sectionId = (section: TaskSection) => `task-${section}`;

/** Прокрутить карточку к секции и поставить на неё фокус. */
function openSection(section: TaskSection) {
  const element = document.getElementById(sectionId(section));
  if (!element) return;
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  element.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
  element.focus({ preventScroll: true });
}

/** Обёртка секции, к которой ведут подсказка в шапке и ошибка сохранения. */
function SectionAnchor({ section, children }: { section: TaskSection; children: React.ReactNode }) {
  return (
    <div
      id={sectionId(section)}
      tabIndex={-1}
      className="scroll-mt-20 rounded-[14px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {children}
    </div>
  );
}

function DefinitionEditor({
  task,
  data,
  editable,
  onClose,
  onSaved,
}: {
  task: TaskDefinition | "new";
  data: TaskData;
  editable: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [deleting, setDeleting] = useState(false);
  const canFinance = data.permissions.includes("payroll.configure"),
    canPublish = data.permissions.includes("schedule.checklist_publish");
  const [value, setValue] = useState<TaskInput>(() =>
      task === "new"
        ? {
            request_key: crypto.randomUUID(),
            name: "",
            instructions: "",
            instruction_page_id: null,
            template_id: null,
            review_mode: "manager",
            items: [],
            kind: "checklist",
            count_config: null,
            recurrence: { unit: "week", interval: 1, anchor: data.today },
            starts_on: data.today,
            enabled: false,
            penalty_enabled: canFinance,
            fine_amount: null,
            reward_amount: null,
            equipment_groups: [],
          }
        : task,
    ),
    [busy, setBusy] = useState(false),
    [dirty, setDirty] = useState(false);
  const recurrence = value.recurrence ?? {
    unit: "week" as const,
    interval: 1,
    anchor: data.today,
  };
  const [equipmentTexts, setEquipmentTexts] = useState(() =>
    value.equipment_groups.map((group) => group.join(", ")),
  );
  // Пункт, добавленный кнопкой в шапке раздела: фокус на нём, а не в начале списка.
  const [focusItem, setFocusItem] = useState<string | null>(null);
  const [expandedHints, setExpandedHints] = useState(() =>
    value.items.filter((point) => point.hint).map((point) => point.id),
  );
  const set = <K extends keyof TaskInput>(key: K, v: TaskInput[K]) => {
    setDirty(true);
    setValue((s) => ({ ...s, [key]: v }));
  };
  const item = (index: number, patch: Partial<ChecklistItem>) =>
    set(
      "items",
      value.items.map((x, i) => (i === index ? { ...x, ...patch } : x)),
    );
  const counting = value.kind === "stock_count";
  async function submit() {
    const missing = taskSetupParts(value);
    if (value.enabled && missing.length) {
      toast.error(
        `Чтобы задача назначалась, добавьте: ${missing.map((part) => part.label).join(", ")}`,
      );
      openSection(missing[0].section);
      return;
    }
    if (counting) {
      const problem = value.count_config && countConfigProblem(value.count_config);
      if (problem) {
        toast.error(problem);
        openSection("checklist");
        return;
      }
    }
    const equipmentGroups = equipmentTexts.map((text) =>
      text
        .split(/[,;\s]+/)
        .filter(Boolean)
        .map(Number),
    );
    if (
      equipmentGroups.some(
        (group) =>
          group.length === 0 ||
          group.some((n) => !Number.isInteger(n) || n < 1 || n > 999),
      )
    ) {
      toast.error("Укажите в группах целые номера оборудования от 1 до 999");
      return;
    }
    setBusy(true);
    try {
      // Инструкцию могли править прямо в задаче: дописываем её в базу знаний
      // до сохранения, чтобы задача взяла последний текст.
      await flushAllPendingSaves();
      const r = await saveTask({
        ...value,
        // Штраф выключен и поле скрыто: непрочитанный текст в нём сохранению не мешает.
        fine_amount: isAmountInvalid(value.fine_amount) ? null : value.fine_amount,
        // Взвешивание принимается автоматически и не имеет пунктов чек-листа.
        ...(counting ? { review_mode: "auto", items: [] } : {}),
        equipment_groups: equipmentGroups,
      });
      if (r.error) toast.error(r.error);
      else {
        toast.success(
          r.existing
            ? "Задача уже создана. Загружена сохранённая версия"
            : "Задача сохранена",
        );
        await onSaved();
      }
    } catch {
      toast.error("Не удалось сохранить задачу");
    } finally {
      setBusy(false);
    }
  }
  const status = definitionStatus(task === "new" ? value : task);
  // Шапка показывает сохранённое название, как карточки должности и
  // подразделения: правка видна в поле, а не в заголовке.
  const title = task === "new" ? "Новая задача" : task.name;
  function reset() {
    if (task === "new") {
      onClose();
      return;
    }
    setValue(task);
    setEquipmentTexts(task.equipment_groups.map((group) => group.join(", ")));
    setExpandedHints(task.items.filter((point) => point.hint).map((point) => point.id));
    setDirty(false);
  }
  return (
    <TaskScreen
      title={task === "new" ? "Новая задача" : task.name}
      onBack={onClose}
      dirty={dirty}
      busy={busy}
    >
      {/* Карточка сущности по канону: плитка вместо фото, статус под названием. */}
      <ProfileHeader
        name={title}
        wrapName
        avatar={
          <div
            aria-hidden
            className="flex size-14 items-center justify-center rounded-[14px] bg-muted text-muted-foreground"
          >
            {counting ? <Scale className="size-7" /> : <ListChecks className="size-7" />}
          </div>
        }
      >
        {task !== "new" && (
          <StatusBadge tone={taskStatusTone(status)}>{status}</StatusBadge>
        )}
        {task !== "new" && status !== "Работает" && (
          <TaskSetupHint task={task} />
        )}
      </ProfileHeader>
      {/* Все секции подряд, без вкладок: полей немного, и видно задачу целиком. */}
      <div className="space-y-5">
        <fieldset disabled={!editable || busy} className="min-w-0 space-y-5">
        <ProfileSection title="Основное">
          <Field label="Вид задачи">
            {task === "new" ? (
              <TaskSelect
                value={value.kind}
                onChange={(kind) => {
                  if (kind !== "checklist" && kind !== "stock_count") return;
                  setDirty(true);
                  setValue((s) => ({
                    ...s,
                    kind,
                    // Вид задаёт приёмку: взвешивание принимается автоматически.
                    review_mode: kind === "stock_count" ? "auto" : "manager",
                  }));
                }}
                options={[
                  { value: "checklist", label: "Чек-лист" },
                  ...(data.permissions.includes("inventory.finalize_results")
                    ? [{ value: "stock_count", label: "Взвешивание табака" }]
                    : []),
                ]}
              />
            ) : (
              <Input
                readOnly
                value={counting ? "Взвешивание табака" : "Чек-лист"}
              />
            )}
          </Field>
          <Field label="Название">
            <Input
              value={value.name}
              onChange={(e) => set("name", e.target.value)}
              placeholder="Что нужно сделать"
            />
          </Field>
              <InstructionPagePicker
                data={data}
                value={value.instruction_page_id}
                onChange={(id) => set("instruction_page_id", id)}
                name={value.name}
                disabled={!editable || busy}
            />
              {!value.instruction_page_id && value.instructions && (
                <Disclosure
                  title="Прежний текст инструкции"
                  triggerClassName="text-sm text-muted-foreground"
                >
                  <p className="mt-3 whitespace-pre-wrap text-sm text-muted-foreground">
                    {value.instructions}
                  </p>
                </Disclosure>
              )}
        </ProfileSection>
          <SectionAnchor section="checklist">
        {counting ? (
          <CountConfigEditor
            value={value.count_config}
            onChange={(config) => set("count_config", config)}
            disabled={!editable || busy}
          />
        ) : (
        <ProfileSection
          title="Чек-лист"
          description={
            value.items.length
              ? countRu(value.items.length, "пункт", "пункта", "пунктов")
              : "Пунктов пока нет"
          }
          actions={
            editable ? (
              <ProfileSectionAddButton
                onClick={() => {
                  const next = newItem();
                  setFocusItem(next.id);
                  set("items", [...value.items, next]);
                }}
              >
                Добавить пункт
              </ProfileSectionAddButton>
            ) : undefined
          }
        >
          <div className="divide-y">
            {value.items.map((x, i) => (
                  <div
                    key={x.id}
                    className="space-y-3 py-4 first:pt-0 last:pb-0"
                  >
                <div className="flex items-start gap-3">
                  <span className="w-4 shrink-0 pt-2.5 text-sm tabular-nums text-muted-foreground">
                    {i + 1}.
                  </span>
                  <div className="min-w-0 flex-1 space-y-2">
                    <ChecklistText
                      autoFocus={x.id === focusItem}
                      aria-label={`Пункт ${i + 1}`}
                      value={x.title}
                      onChange={(e) => item(i, { title: e.target.value })}
                    />
                    <div className="-mr-10 flex flex-wrap items-center gap-x-3 gap-y-2 sm:mr-0">
                      <div className="w-28 shrink-0">
                        <TaskSelect
                          label={`Тип ответа для пункта ${i + 1}`}
                          disabled={!editable || busy}
                          value={x.kind}
                          onChange={(kind) =>
                            item(i, {
                              kind: kind as ChecklistItem["kind"],
                                  required:
                                    kind === "info" ? false : x.required,
                            })
                          }
                          options={[
                            { value: "check", label: "Отметка" },
                            { value: "photo", label: "Фото" },
                            { value: "text", label: "Текст" },
                            { value: "number", label: "Число" },
                            { value: "info", label: "Подсказка" },
                          ]}
                        />
                      </div>
                      {x.kind !== "info" && (
                        <Check
                          checked={x.required}
                          onChange={(required) => item(i, { required })}
                        >
                          Обязательно
                        </Check>
                      )}
                      {!expandedHints.includes(x.id) && (
                        <Button
                          variant="link"
                          size="sm"
                          className="h-auto p-0 text-[13px] text-muted-foreground"
                          aria-label={`Добавить пояснение к пункту ${i + 1}`}
                          onClick={() =>
                            setExpandedHints((ids) => [...ids, x.id])
                          }
                        >
                          Добавить пояснение
                        </Button>
                      )}
                    </div>
                    {expandedHints.includes(x.id) && (
                          <div className="flex items-start gap-2">
                      <ChecklistText
                        aria-label={`Пояснение к пункту ${i + 1}`}
                        placeholder="Пояснение к пункту"
                        value={x.hint}
                              onChange={(e) =>
                                item(i, { hint: e.target.value })
                              }
                      />
                            <Button
                              variant="ghost"
                              size="icon"
                              className="size-9 shrink-0 text-muted-foreground"
                              aria-label={`Убрать пояснение к пункту ${i + 1}`}
                              onClick={() => {
                                if (x.hint) item(i, { hint: "" });
                                setExpandedHints((ids) =>
                                  ids.filter((id) => id !== x.id),
                                );
                              }}
                            >
                              <X className="size-4" />
                            </Button>
                          </div>
                    )}
                    {x.kind === "number" && (
                      <div className="grid gap-3 sm:grid-cols-3">
                        <Field label="Минимум">
                          <Input
                            type="number"
                            value={x.min ?? ""}
                            onChange={(e) =>
                              item(i, {
                                min:
                                  e.target.value === ""
                                    ? null
                                    : Number(e.target.value),
                              })
                            }
                          />
                        </Field>
                        <Field label="Максимум">
                          <Input
                            type="number"
                            value={x.max ?? ""}
                            onChange={(e) =>
                              item(i, {
                                max:
                                  e.target.value === ""
                                    ? null
                                    : Number(e.target.value),
                              })
                            }
                          />
                        </Field>
                        <Field label="Единица">
                          <Input
                            value={x.unit}
                                onChange={(e) =>
                                  item(i, { unit: e.target.value })
                                }
                            placeholder="шт., °C, мл"
                          />
                        </Field>
                      </div>
                    )}
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="shrink-0 text-muted-foreground"
                    aria-label={`Удалить пункт ${i + 1}`}
                    onClick={() =>
                      set(
                        "items",
                        value.items.filter((_, n) => n !== i),
                      )
                    }
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </ProfileSection>
        )}
          </SectionAnchor>
          <SectionAnchor section="assignment">
        <ProfileSection title="Выполнение">
          <Field label="Шаблон смены">
            <TaskSelect
              disabled={!editable || busy}
                  value={value.template_id ?? ""}
                  onChange={(template) => set("template_id", template || null)}
              options={[
                { value: "", label: "Выберите шаблон смены" },
                ...data.templates.map((template) => ({
                  value: template.id,
                  label: template.name,
                })),
              ]}
            />
          </Field>
          <p className="-mt-1 text-[13px] leading-snug text-muted-foreground">
                Задачу получит сотрудник, назначенный на этот шаблон в
                расписании.
          </p>
          {counting ? (
            <p className="text-[13px] leading-snug text-muted-foreground">
              Взвешивание принимается автоматически: после сдачи результат сразу
              проводится в учёте.
            </p>
          ) : (
            <SwitchRow
              label="Требуется приёмка"
              description="Выполнение засчитывается после проверки управляющим, для этого нужен чек-лист. Без приёмки засчитывается сразу, как сотрудник отметит выполнение, и чек-лист можно не заводить."
              checked={value.review_mode === "manager"}
              onChange={(required) =>
                set("review_mode", required ? "manager" : "auto")
              }
              disabled={!editable || busy}
            />
          )}
        </ProfileSection>
          </SectionAnchor>

          <SectionAnchor section="recurrence">
        <ProfileSection title="Повторение">
              <SwitchRow
                label="Повторять задачу"
                checked={value.recurrence !== null}
                onChange={(enabled) =>
                  set("recurrence", enabled ? recurrence : null)
                }
                disabled={!editable || busy}
              />
              <fieldset
                disabled={value.recurrence === null}
                className="space-y-4"
              >
          <div className="grid grid-cols-2 gap-4">
            <Field label="Повторять раз в">
              <Input
                type="number"
                min={1}
                max={52}
                      value={recurrence.interval}
                onChange={(e) =>
                  set("recurrence", {
                          ...recurrence,
                    interval: Number(e.target.value),
                  })
                }
              />
            </Field>
            <Field label="Период">
              <TaskSelect
                disabled={!editable || busy}
                      value={recurrence.unit}
                onChange={(unit) =>
                  set("recurrence", {
                          ...recurrence,
                    unit: unit as "week" | "month",
                  })
                }
                options={[
                  { value: "week", label: "Неделю" },
                  { value: "month", label: "Месяц" },
                ]}
              />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Первое повторение">
              <DatePicker
                disabled={!editable || busy}
                      value={recurrence.anchor}
                clearable={false}
                onChange={(anchor) =>
                        set("recurrence", { ...recurrence, anchor })
                }
              />
            </Field>
            <Field label="Назначать с">
              <DatePicker
                disabled={!editable || busy}
                value={value.starts_on}
                clearable={false}
                onChange={(date) => set("starts_on", date)}
              />
            </Field>
          </div>
              </fieldset>
          <div className="border-t pt-4">
            <SwitchRow
              label="Автоматически назначать задачу"
              checked={value.enabled}
              disabled={!editable || busy || !canPublish}
              onChange={(enabled) => set("enabled", enabled)}
            />
          </div>
        </ProfileSection>
          </SectionAnchor>

        <ProfileSection title="Начисления">
          <fieldset disabled={!canFinance} className="min-w-0 space-y-4">
            <SwitchRow
              label="Учитывать невыполнение"
              checked={value.penalty_enabled}
              disabled={!editable || busy || !canFinance}
              onChange={(enabled) => set("penalty_enabled", enabled)}
            />
            {value.penalty_enabled && (
              <Field label="Штраф">
                <AmountInput
                  value={value.fine_amount ?? null}
                  placeholder="По правилам заведения"
                  onChange={(amount) => set("fine_amount", amount)}
                />
              </Field>
            )}
            <Field label="Премия за выполнение после переноса">
              <AmountInput
                value={value.reward_amount ?? null}
                placeholder="Без премии"
                onChange={(amount) => set("reward_amount", amount)}
              />
            </Field>
            <p className="text-[13px] leading-snug text-muted-foreground">
                  Деньги, бонусы и предупреждения определяются правилами
                  зарплаты заведения.
            </p>
          </fieldset>
        </ProfileSection>

        {equipmentTexts.length > 0 && (
          <ProfileSection
            title="Оборудование"
            description="Группы сменяются при каждом повторении, независимо от начала месяца."
          >
            <div className="grid gap-4 sm:grid-cols-2">
              {equipmentTexts.map((text, i) => (
                <Field key={i} label={`Группа ${i + 1}`}>
                  <Input
                    aria-label={`Группа оборудования ${i + 1}`}
                    value={text}
                    onChange={(e) => {
                      setDirty(true);
                      setEquipmentTexts((groups) =>
                        groups.map((group, n) =>
                          n === i ? e.target.value : group,
                        ),
                      );
                    }}
                  />
                </Field>
              ))}
            </div>
          </ProfileSection>
        )}
      </fieldset>
        {editable && task !== "new" && (
          <ProfileDangerAction
            icon={Trash2}
            title="Удалить задачу"
            description="Задача исчезнет из списка, будущие незаполненные задания отменятся. Задания на сегодня, отчёты, история и начисления сохранятся."
            actionLabel="Удалить"
            onAction={() => setDeleting(true)}
            disabled={busy}
          />
        )}
      </div>
      {editable && (
        <SaveBar
          dirty={dirty}
          saving={busy}
          blocked={
            !value.name.trim()
              ? "Укажите название задачи"
              : amountsError(value.penalty_enabled ? value.fine_amount : null, value.reward_amount)
          }
          onSave={() => void submit()}
          onReset={reset}
        />
      )}
      <DeleteTaskDialog
        task={deleting && task !== "new" ? task : null}
        onClose={() => setDeleting(false)}
        onDeleted={onSaved}
      />
    </TaskScreen>
  );
}
export function TaskReport({
  occurrence: o,
  data,
  onClose,
  onSaved,
  embedded = false,
  closeRef,
}: {
  occurrence: TaskOccurrence;
  data: Pick<TaskData, "userId" | "permissions" | "timezone">;
  onClose: () => void;
  onSaved: () => Promise<void>;
  /** Отчёт в панели главной станции: без крошек и описания (они в шапке панели). */
  embedded?: boolean;
  /** Закрытие панели снаружи — через проверку несохранённых изменений (`TaskScreen`). */
  closeRef?: React.MutableRefObject<(() => void) | null>;
}) {
  const [answers, setAnswers] = useState<Record<string, Answer>>(o.answers),
    [comment, setComment] = useState(o.review_comment),
    [correctUntil, setCorrectUntil] = useState(""),
    [busy, setBusy] = useState(false),
    // Какое действие шапки выполняется — у его кнопки иконку сменяет Loader2.
    [acting, setActing] = useState<string | null>(null),
    [dirty, setDirty] = useState(false),
    [urls, setUrls] = useState<Record<string, string>>({}),
    [history, setHistory] = useState<Extract<Awaited<ReturnType<typeof taskHistory>>, { ok: true }>["data"]>(
      [],
    );
  useEffect(() => {
    setAnswers(o.answers);
    setDirty(false);
    setComment(o.review_comment);
  }, [o.answers, o.version, o.review_comment]);
  useEffect(() => {
    let alive = true;
    if (o.planned) return;
    taskHistory(o.id)
      .then(unwrapAction)
      .then((h) => alive && setHistory(h))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [o.id, o.version, o.planned]);
  useEffect(() => {
    let alive = true;
    const paths = Object.values(answers).filter(
      (a): a is string => typeof a === "string" && a.startsWith(o.id + "/"),
    );
    Promise.all(paths.map(async (p) => ({ p, r: await taskPhotoUrl(p) })))
      .then((rows) => {
        if (alive)
          setUrls(
            Object.fromEntries(
              rows.filter((x) => x.r.url).map((x) => [x.p, x.r.url!]),
            ),
          );
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [answers, o.id]);
  const editable =
      !o.planned &&
      o.user_id === data.userId &&
      ["assigned", "in_progress", "returned"].includes(o.status),
    review =
      data.permissions.includes("schedule.review") &&
      o.status === "submitted" &&
      o.user_id !== data.userId;
  const setAnswer = (id: string, v: Answer) => {
    setAnswers((a) => ({ ...a, [id]: v }));
    setDirty(true);
  };
  async function act(action: string) {
    if (action === "run.submit") {
      const missing = missingItems(o.snapshot.items, answers);
      if (missing.length) {
        toast.error(`Заполните: ${missing[0]}`);
        return;
      }
    }
    if (
      action === "run.return" &&
      (!correctUntil ||
        !Number.isFinite(new Date(correctUntil).getTime()) ||
        new Date(correctUntil).getTime() <= Date.now())
    ) {
      toast.error("Укажите будущий срок исправления");
      return;
    }
    setBusy(true);
    setActing(action);
    try {
      const r = await taskRunCommand(action, {
        id: o.id,
        version: o.version,
        answers,
        comment,
        ...(action === "run.return"
          ? { correct_until: new Date(correctUntil).toISOString() }
          : {}),
      });
      if (r.error) toast.error(r.error);
      else {
        setDirty(false);
        toast.success(
          action === "run.save"
            ? "Отчёт сохранён"
            : action === "run.submit"
              ? o.snapshot.review_mode === "auto"
                ? "Задача выполнена"
                : "Отчёт отправлен на проверку"
              : action === "run.approve"
                ? "Выполнение принято"
                : "Отчёт возвращён",
        );
        await onSaved();
      }
    } catch {
      toast.error("Не удалось сохранить отчёт");
    } finally {
      setBusy(false);
      setActing(null);
    }
  }
  async function upload(id: string, file: File | undefined) {
    if (!file) return;
    setBusy(true);
    try {
      const form = new FormData();
      form.set("file", file);
      const r = await uploadTaskPhoto(o.id, id, form);
      if (r.error) toast.error(r.error);
      else if (r.path) setAnswer(id, r.path);
    } catch {
      toast.error("Не удалось загрузить фото");
    } finally {
      setBusy(false);
    }
  }
  // Боковая панель — история задачи. Инструкция остаётся в основной колонке
  // над отчётом: на телефоне сводка стоит под содержимым, а длинная
  // инструкция не помещалась бы в закреплённую панель.
  const reportAside = history.length > 0 ? (
    <div className="flex flex-col gap-4 rounded-[14px] border bg-card p-5">
        {history.length > 0 && (
          <Disclosure title="История" triggerClassName="text-sm font-medium">
            <div className="mt-3 space-y-3">
              {history.map((h) => (
                <div key={h.id} className="text-sm">
                  <p>{actionLabels[h.action] || "Событие задачи"}</p>
                  <p className="text-xs text-muted-foreground">
                    {formatDayMonthTime(h.created_at, new Date(), data.timezone)}
                  </p>
                  {h.details.comment && <p>{h.details.comment}</p>}
                </div>
              ))}
            </div>
          </Disclosure>
        )}
    </div>
  ) : undefined;
  return (
    <TaskScreen
      aside={reportAside}
      embedded={embedded}
      closeRef={closeRef}
      onBack={onClose}
      backLabel="К расписанию"
      backHref="/schedule"
      dirty={dirty}
      busy={busy}
      title={o.snapshot.name}
      description={`${o.planned ? "План" : taskStatus[o.status]} · ${o.employee_name || "Без сотрудника"}`}
      actions={
        <div className="flex w-full flex-wrap justify-end gap-2">
          {editable && (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void act("run.save")}
              >
                Сохранить
              </Button>
              <Button size="sm" disabled={busy} onClick={() => void act("run.submit")}>
                {acting === "run.submit" ? (
                  <Loader2 className="animate-spin" />
                ) : o.snapshot.review_mode === "auto" ? (
                  <CheckIcon />
                ) : (
                  <Send />
                )}
                {o.snapshot.review_mode === "auto"
                  ? "Завершить"
                  : "Сдать на проверку"}
              </Button>
            </>
          )}
          {review && (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void act("run.return")}
              >
                Вернуть
              </Button>
              <Button size="sm" disabled={busy} onClick={() => void act("run.approve")}>
                {acting === "run.approve" ? <Loader2 className="animate-spin" /> : <CheckIcon />}
                Принять
              </Button>
            </>
          )}
        </div>
      }
    >
      <div className="flex min-w-0 flex-col gap-6">
        {o.planned && (
          <p className="text-sm text-muted-foreground">
            Предварительное назначение. Отчёт станет доступен после
            автоматического создания задания.
          </p>
        )}
        {o.blocker && <p className="text-sm text-destructive">{o.blocker}</p>}
        {o.deadline_at && (
          <p className="text-sm text-muted-foreground">
            Сдать до{" "}
            {formatDayMonthTime(o.deadline_at, new Date(), data.timezone)}
          </p>
        )}
        {o.review_comment && (
          <div className="rounded-md border bg-muted/30 p-4">
            <p className="text-sm font-medium">Замечания управляющего</p>
            <p className="text-sm">{o.review_comment}</p>
          </div>
        )}
        {o.equipment.length > 0 && (
          <p className="text-sm font-medium">
            В этот раз: камеры № {o.equipment.join(", ")}
          </p>
        )}
        {o.snapshot.instruction_snapshot ? (
          <Disclosure
            defaultOpen
            title={`Инструкция: ${o.snapshot.instruction_snapshot.title}`}
            triggerClassName="text-sm font-medium"
          >
            <InstructionBody
              instruction={o.snapshot.instruction_snapshot}
              kbAccess={data.permissions.includes("kb.view_pages")}
            />
          </Disclosure>
        ) : (
          (o.snapshot.instructions || o.snapshot.source_url) && (
          <Disclosure title="Инструкция" triggerClassName="text-sm font-medium">
            {o.snapshot.instructions && (
              <p className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground">
                {o.snapshot.instructions}
              </p>
            )}
            {o.snapshot.source_url && (
              <a
                href={o.snapshot.source_url}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-3 inline-block text-sm text-primary underline underline-offset-4"
              >
                Исходная инструкция с иллюстрациями
              </a>
            )}
          </Disclosure>
          )
        )}
        {o.snapshot.items.length > 0 && (
        <ProfileSection title="Отчёт">
          {o.snapshot.items.map((i, index) => (
            <div key={i.id} className="space-y-2 border-b pb-4">
              <Label className="leading-relaxed">
                {index + 1}. {i.title}
                {i.required && i.kind !== "info" ? " *" : ""}
              </Label>
              {i.hint && (
                <p className="text-sm text-muted-foreground">{i.hint}</p>
              )}
              {i.kind === "check" ? (
                <Check
                  disabled={!editable || busy}
                  checked={answers[i.id] === true}
                  onChange={(v) => editable && !busy && setAnswer(i.id, v)}
                >
                  {answers[i.id] === true ? "Готово" : "Отметить выполнение"}
                </Check>
              ) : i.kind === "photo" ? (
                <div className="space-y-2">
                  {typeof answers[i.id] === "string" &&
                    urls[answers[i.id] as string] && (
                      <Image
                        src={urls[answers[i.id] as string]}
                        alt={i.title}
                        width={420}
                        height={280}
                        className="max-h-72 w-full rounded-md object-contain"
                        unoptimized
                      />
                    )}
                  {editable && (
                    <label className={`touch-target inline-flex cursor-pointer items-center gap-2 text-sm text-primary ${fileLabelFocusClass}`}>
                      <Camera className="h-4 w-4" />
                      {answers[i.id] ? "Заменить фото" : "Добавить фото"}
                      <input
                        aria-label={`Фото: ${i.title}`}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        capture="environment"
                        className="sr-only"
                        disabled={busy}
                        onChange={(e) => void upload(i.id, e.target.files?.[0])}
                      />
                    </label>
                  )}
                </div>
              ) : i.kind === "text" ? (
                <Textarea
                  aria-label={i.title}
                  disabled={!editable || busy}
                  maxLength={i.max_length}
                  value={String(answers[i.id] ?? "")}
                  onChange={(e) => setAnswer(i.id, e.target.value)}
                />
              ) : i.kind === "number" ? (
                <Input
                  aria-label={i.title}
                  type="number"
                  disabled={!editable || busy}
                  min={i.min ?? undefined}
                  max={i.max ?? undefined}
                  value={
                    answers[i.id] === null ? "" : String(answers[i.id] ?? "")
                  }
                  onChange={(e) =>
                    setAnswer(
                      i.id,
                      e.target.value === "" ? null : Number(e.target.value),
                    )
                  }
                />
              ) : null}
            </div>
          ))}
        </ProfileSection>
        )}
        {review && (
          <div className="space-y-4">
            <Field label="Замечания">
              <Textarea
                value={comment}
                onChange={(e) => {
                  setComment(e.target.value);
                  setDirty(true);
                }}
                placeholder="Обязательно при возврате"
              />
            </Field>
            <Field label="Срок исправления при возврате">
              <DateTimeField
                value={correctUntil}
                onChange={(next) => {
                  setCorrectUntil(next);
                  setDirty(true);
                }}
              />
            </Field>
            <p className="text-xs text-muted-foreground">
              Время вашего устройства. При возврате укажите срок в пределах 30
              дней.
            </p>
          </div>
        )}
      </div>
    </TaskScreen>
  );
}
const messageKinds: Record<string, string> = {
  daily: "Задачи на день",
  schedule_open: "Напоминание: график открыт",
  schedule_deadline: "Напоминание о сроке графика",
  monday: "Напоминание о графике",
  wednesday: "Напоминание о графике",
};

/**
 * Сообщения в Telegram, отправку которых сервер не смог подтвердить (связь
 * с Telegram оборвалась на полпути). Сообщение могло дойти, а могло нет —
 * повтор вслепую рискует продублировать его, поэтому решает человек,
 * заглянув в чат. Висит над списком задач, пока по нему не решат; за
 * прошедшие дни такие сообщения гаснут сами.
 */
function TaskMessageErrors({
  messages,
  today,
  onSaved,
}: {
  messages: TaskData["messages"];
  today: string;
  onSaved: () => Promise<void>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();
  // Ошибку отправки очередь повторяет сама (до 5 попыток) — показываем её,
  // только когда попытки кончились. «Не знаем, дошло ли» — сразу.
  const pending = messages.filter(
    (m) =>
      m.business_date >= today &&
      (m.state === "review" || m.attempts >= 5),
  );
  if (!pending.length) return null;
  async function run(id: string, action: "retry" | "confirm") {
    if (
      action === "retry" &&
      !(await confirm({
        title: "Отправить сообщение ещё раз?",
        description:
          "Убедитесь, что в чате его нет: если оно всё-таки дошло, сотрудники получат его дважды.",
        confirmLabel: "Отправить",
      }))
    )
      return;
    setBusy(id);
    try {
      const r =
        action === "retry"
          ? await retryTaskMessage(id)
          : await confirmTaskMessage(id);
      if (r.error) toast.error(r.error);
      else {
        toast.success(
          action === "retry"
            ? "Сообщение поставлено в очередь"
            : "Отметили, что сообщение дошло",
        );
        await onSaved();
      }
    } catch {
      toast.error("Не удалось обработать сообщение");
    } finally {
      setBusy(null);
    }
  }
  return (
    <div
      role="alert"
      className="space-y-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm"
    >
      <div className="space-y-1">
        <p className="font-medium">
          {pending.length === 1
            ? "Сообщение в Telegram требует проверки"
            : `Сообщения в Telegram требуют проверки: ${pending.length}`}
        </p>
        <p className="text-muted-foreground">
          Связь с Telegram оборвалась во время отправки, поэтому неизвестно,
          дошло ли сообщение. Загляните в чат: если оно там есть, отметьте
          это, если нет — отправьте ещё раз.
        </p>
      </div>
      <ul className="divide-y divide-amber-500/20">
        {pending.map((m) => (
          <li
            key={m.id}
            className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
          >
            <span className="min-w-0">
              {messageKinds[m.kind] ?? "Сообщение"} · {dayLabel(m.business_date)}
              {m.state === "error" && m.error && (
                <span className="block text-xs text-muted-foreground">
                  Не отправилось: {m.error}
                </span>
              )}
            </span>
            <span className="flex gap-2">
              {m.state === "review" && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!!busy}
                  onClick={() => void run(m.id, "confirm")}
                >
                  Есть в чате
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={!!busy}
                onClick={() => void run(m.id, "retry")}
              >
                Отправить ещё раз
              </Button>
            </span>
          </li>
        ))}
      </ul>
      {dialog}
    </div>
  );
}

/**
 * Дата и время вместо нативного `datetime-local`: отдаёт ту же строку
 * `YYYY-MM-DDTHH:mm` (локальное время устройства), а пока не выбрана
 * одна из частей — пустую строку, как нативное поле с неполным значением.
 */
function DateTimeField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const [date, setDate] = useState(value.slice(0, 10));
  const [time, setTime] = useState(value.slice(11, 16));
  const update = (nextDate: string, nextTime: string) => {
    setDate(nextDate);
    setTime(nextTime);
    onChange(nextDate && nextTime ? `${nextDate}T${nextTime}` : "");
  };
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_8rem] gap-2">
      <DatePicker value={date} onChange={(next) => update(next, time)} />
      <TimePicker value={time} onChange={(next) => update(date, next)} />
    </div>
  );
}
