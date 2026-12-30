"use client";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ArrowLeftRight, CheckCircle2, Loader2, TriangleAlert } from "lucide-react";
import { useConfirm } from "@/components/shared/confirm-dialog";
import { MonthPicker } from "@/components/shared/month-picker";
import { Button } from "@/components/ui/button";
import { DrawerSection } from "@/components/ui/drawer-blocks";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { Field } from "@/components/ui/field";
import { OptionSelect } from "@/components/ui/option-select";
import { Textarea } from "@/components/ui/textarea";
import { unwrapAction } from "@/lib/actions/result";
import { deploySafe, useDeployDraft } from "@/lib/deploy/client";
import { RESTORED_TEXT } from "@/lib/deploy/failure";
import { pluralRu } from "@/lib/format/plural";
import {
  autoCells,
  cellState,
  dateRoster,
  familiarPeople,
  guessGroup,
  isoWeekday,
  matchPerson,
  missingDays,
  monthShiftTo,
  rosterMonth,
  templateGroups,
  type Cells,
  type CellState,
  type RosterPerson,
} from "@/lib/schedule/roster-plan";
import { MAX_ROSTER_TEXT, type RosterText } from "@/lib/schedule/roster-text";
import { DAY_NAMES, templateTimesFor } from "@/lib/schedule/template-times";
import { assignmentFields, shiftAssignee, type ScheduleData, type ShiftTemplate } from "@/lib/schedule/types";
import { addDays, dateInZone, dayLabel, instantInZone } from "@/lib/schedule/utils";
import { scheduleCommand } from "../actions";
import { createRosterShifts, readRoster, type RosterCreated, type RosterSlot } from "../roster-actions";
import { EmployeePicker, employeeOptions } from "./employee-picker";

export const ROSTER_FORM = "schedule.roster";

const read = deploySafe(readRoster);
const createShifts = deploySafe(createRosterShifts);
const publishShifts = deploySafe(scheduleCommand);

const message = (error: unknown, fallback: string) =>
  error instanceof Error && /[а-яё]/i.test(error.message) ? error.message : fallback;
const shiftsWord = (n: number) => pluralRu(n, "смену", "смены", "смен");

/** Люди для поиска по имени: штатные, подменные и бывшие подменные. */
function rosterPeople(data: ScheduleData): RosterPerson[] {
  const { staff, recent, former } = employeeOptions(data);
  const profile = new Map(data.staff.map((s) => [s.user_id, s]));
  const people = new Map<string, RosterPerson>();
  for (const option of staff) {
    const s = profile.get(option.value);
    people.set(option.value, { id: option.value, first: s?.first_name ?? "", last: s?.last_name ?? "" });
  }
  for (const [options, isFormer] of [[recent, false], [former, true]] as const)
    for (const option of options) {
      const [first = "", ...last] = option.name.trim().split(/\s+/);
      people.set(option.value, { id: option.value, first, last: last.join(" "), former: isFormer });
    }
  return [...people.values()];
}

/**
 * «Смены списком»: сообщение с графиком → таблица по дням → черновики.
 * Текст читает нейросеть, а людей, даты и занятые места проверяет
 * приложение (roster-plan.ts); до «Создать» ничего не записывается.
 */
export function RosterDrawer({
  open,
  data,
  initialText = "",
  restored = false,
  personName,
  payModel,
  canPublish,
  onClose,
  onChanged,
}: {
  open: boolean;
  data: ScheduleData;
  initialText?: string;
  /** Текст вернулся после обновления приложения. */
  restored?: boolean;
  personName: (key: string | null) => string;
  /** Модель оплаты подменного — то же правило, что и в форме смены. */
  payModel: (
    person: string,
    shift: { role_id: string | null; department_id?: string | null; starts_at?: string | null },
  ) => string | null;
  canPublish: boolean;
  onClose: (firstDate: string | null) => void;
  /** Перечитать расписание. */
  onChanged: () => Promise<void>;
}) {
  const [text, setText] = useState(initialText);
  const [roster, setRoster] = useState<RosterText | null>(null);
  const [groupKey, setGroupKey] = useState("");
  const [month, setMonth] = useState<string | null>(null);
  /** Кого выбрали вместо имени из текста — сразу на весь список. */
  const [chosen, setChosen] = useState<Record<string, string | null>>({});
  const [edits, setEdits] = useState<Record<string, Cells>>({});
  /** Дни, где людей поменяли местами: переставляем имена, чтобы и невыбранное имя не пропало. */
  const [swapped, setSwapped] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<"read" | "create" | "publish" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<(RosterCreated & { firstDate: string | null; published: boolean }) | null>(null);
  const { confirm, dialog } = useConfirm();
  useDeployDraft(ROSTER_FORM, open && !done, { text });

  const today = dateInZone(new Date(), data.timezone);
  const groups = useMemo(() => templateGroups<ShiftTemplate>(data.templates), [data.templates]);
  const people = useMemo(() => rosterPeople(data), [data]);
  const shifts = useMemo(
    () =>
      data.shifts.map((s) => ({
        date: dateInZone(s.starts_at, data.timezone),
        template_id: s.template_id,
        person: shiftAssignee(s),
      })),
    [data.shifts, data.timezone],
  );
  const group = groups.find((g) => g.key === groupKey);

  const names = useMemo(() => [...new Set(roster?.days.flatMap((d) => d.people) ?? [])], [roster]);
  const matches = useMemo(() => {
    const familiar = familiarPeople(group, shifts);
    return new Map(names.map((n) => [n, matchPerson(n, people, familiar)]));
  }, [names, people, group, shifts]);
  const personOf = (n: string) => (n in chosen ? chosen[n] : matches.get(n)?.id ?? null);

  const shift = roster && month ? monthShiftTo(roster.days, today, month) : 0;
  const rows = (roster ? dateRoster(roster.days, today, shift) : []).map((row) => {
    if (!row.date || !group) return { ...row, cells: {} as Cells, written: {} as Record<string, string>, states: {} as Record<string, CellState> };
    const order: (string | null)[] = swapped[row.date] ? [row.people[1] ?? null, row.people[0] ?? null, ...row.people.slice(2)] : row.people;
    const auto = autoCells(row.date, order.map((n) => (n === null ? null : personOf(n))), group);
    const cells: Cells = { ...auto.cells, ...edits[row.date] };
    // Имя из текста для места, где человек ещё не выбран.
    const written: Record<string, string> = {};
    Object.keys(auto.cells).forEach((id, index) => {
      const n = order[index];
      if (!cells[id] && n && !(id in (edits[row.date!] ?? {}))) written[id] = n;
    });
    const states = Object.fromEntries(
      Object.keys(cells).map((id) => [id, cellState({ date: row.date!, templateId: id, cells, shifts })]),
    );
    const notes = auto.extra.length
      ? [...row.notes, `Не хватило шаблона: ${auto.extra.map((i) => order[i]).join(", ")}`]
      : row.notes;
    return { ...row, notes, cells, written, states };
  });

  const slots: RosterSlot[] = rows.flatMap((row) =>
    (group?.templates ?? []).flatMap((template) => {
      const person = row.cells[template.id];
      if (!row.date || !person || row.states[template.id]?.kind !== "create") return [];
      const times = templateTimesFor(template, isoWeekday(row.date))!;
      return [{
        template_id: template.id,
        template_version: template.version,
        date: row.date,
        ...assignmentFields(person),
        payroll_model_id: person.startsWith("payroll:")
          ? payModel(person, {
              role_id: template.role_id,
              department_id: template.department_id,
              starts_at: instantInZone(row.date, times.start_time, data.timezone),
            })
          : null,
      }];
    }),
  );
  const unclear = names.filter((n) => !matches.get(n)?.sure);
  const missing = missingDays(rows.flatMap((r) => (r.date ? [r.date] : [])));
  const states = rows.flatMap((r) => Object.values(r.states));
  const same = states.filter((s) => s.kind === "same").length;
  const label = (template: ShiftTemplate) => template.subtitle.trim() || template.name;
  const templateById = new Map(data.templates.map((t) => [t.id, t]));

  const start = async () => {
    setBusy("read");
    setError(null);
    try {
      const next = unwrapAction(await read(text));
      const found = [...new Set(next.days.flatMap((d) => d.people))].flatMap((n) => matchPerson(n, people, new Set()).options);
      setGroupKey(guessGroup(groups, text, found, shifts) ?? "");
      setMonth(null);
      setChosen({});
      reset();
      setRoster(next);
    } catch (e) {
      setError(message(e, "Не удалось прочитать график. Проверьте соединение и попробуйте ещё раз"));
    } finally {
      setBusy(null);
    }
  };

  const create = async () => {
    setBusy("create");
    setError(null);
    const firstDate = slots[0]?.date ?? null;
    try {
      const result = unwrapAction(await createShifts(slots));
      await onChanged().catch(() => {});
      setDone({ ...result, firstDate, published: false });
    } catch (e) {
      // Часть смен могла создаться до обрыва: перечитываем, и они станут «уже в графике».
      await onChanged().catch(() => {});
      setError(message(e, "Связь прервалась. Проверьте список: созданные смены отмечены «уже в графике»"));
    } finally {
      setBusy(null);
    }
  };

  const publish = async () => {
    if (!done) return;
    const created = new Set(done.created);
    const drafts = data.shifts.filter((s) => created.has(s.id) && !s.published);
    if (!drafts.length) {
      toast.error("Обновите страницу и опубликуйте смены кнопкой «Опубликовать»");
      return;
    }
    setBusy("publish");
    setError(null);
    try {
      const r = await publishShifts("shift.publish_many", {
        shifts: drafts.map((s) => ({ id: s.id, version: s.version })),
      });
      if (r.error) setError(r.error);
      else {
        await onChanged().catch(() => {});
        setDone({ ...done, published: true });
      }
    } catch (e) {
      setError(message(e, "Не удалось опубликовать смены. Проверьте соединение"));
    } finally {
      setBusy(null);
    }
  };

  const close = async () => {
    if (busy) return;
    if (
      roster && !done &&
      !(await confirm({
        title: "Закрыть без создания смен?",
        description: "Разобранный график не сохранится, сообщение придётся вставить заново.",
        confirmLabel: "Закрыть",
        cancelLabel: "Вернуться",
      }))
    )
      return;
    onClose(done?.created.length ? done.firstDate : null);
  };

  const setCell = (date: string, cells: Cells) =>
    setEdits((prev) => ({ ...prev, [date]: { ...prev[date], ...cells } }));
  const swap = (date: string, [first, second]: string[]) => {
    setSwapped((prev) => ({ ...prev, [date]: !prev[date] }));
    setEdits((prev) => {
      const own = prev[date];
      if (!own) return prev;
      const next: Cells = {};
      if (first in own) next[second] = own[first];
      if (second in own) next[first] = own[second];
      return { ...prev, [date]: next };
    });
  };
  const reset = () => {
    setEdits({});
    setSwapped({});
  };

  const errorLine = error && (
    <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive">{error}</p>
  );
  const spinner = <Loader2 className="animate-spin" />;

  return (
    <>
      <EditDrawer
        open={open}
        onOpenChange={(next) => { if (!next) void close(); }}
        title="Смены списком"
        description={
          done
            ? undefined
            : roster
              ? "Проверьте, кто и когда выходит. Смены появятся после «Создать»."
              : "Вставьте сообщение с графиком: любой формат, даты и имена."
        }
        footer={
          done ? (
            <>
              <Button variant={canPublish && !done.published && done.created.length ? "outline" : "default"} disabled={!!busy} onClick={() => void close()}>
                Готово
              </Button>
              {canPublish && !done.published && done.created.length > 0 && (
                <Button disabled={!!busy} onClick={() => void publish()}>
                  {busy === "publish" && spinner}
                  {busy === "publish" ? "Публикация…" : `Опубликовать ${done.created.length} ${shiftsWord(done.created.length)}`}
                </Button>
              )}
            </>
          ) : roster ? (
            <>
              <Button variant="ghost" className="mr-auto" disabled={!!busy} onClick={() => { setRoster(null); setError(null); }}>
                Назад
              </Button>
              <Button disabled={!!busy || !slots.length} onClick={() => void create()}>
                {busy === "create" && spinner}
                {busy === "create"
                  ? "Создание…"
                  : slots.length
                    ? `Создать ${slots.length} ${shiftsWord(slots.length)}`
                    : "Создавать нечего"}
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" disabled={!!busy} onClick={() => void close()}>Отмена</Button>
              <Button disabled={!!busy || !text.trim()} onClick={() => void start()}>
                {busy === "read" && spinner}
                {busy === "read" ? "Читаем график…" : "Разобрать"}
              </Button>
            </>
          )
        }
      >
        {done ? (
          <div className="motion-step-in flex flex-col gap-5">
            <div className="flex items-start gap-3">
              {done.created.length ? (
                <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <TriangleAlert className="mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-400" />
              )}
              <div className="space-y-1">
                <p className="text-base font-semibold">
                  {done.created.length
                    ? `${done.published ? "Опубликовано" : "Создано"}: ${done.created.length} ${pluralRu(done.created.length, "смена", "смены", "смен")}`
                    : "Ни одной смены не создано"}
                </p>
                {done.created.length > 0 && (
                  <p className="text-sm text-muted-foreground">
                    {done.published ? "Сотрудники уже видят их в графике." : "Это черновики: сотрудники увидят их после публикации."}
                  </p>
                )}
              </div>
            </div>
            {done.failed.length > 0 && (
              <DrawerSection title="Не создано">
                <ul className="space-y-2 text-sm">
                  {done.failed.map((f) => {
                    const template = templateById.get(f.template_id);
                    return (
                      <li key={`${f.date}-${f.template_id}`}>
                        <span className="font-medium">{dayLabel(f.date)}{template ? `, ${label(template)}` : ""}</span>
                        <span className="block text-muted-foreground">{f.error}</span>
                      </li>
                    );
                  })}
                </ul>
              </DrawerSection>
            )}
            {errorLine}
          </div>
        ) : roster ? (
          <div className="motion-step-in flex flex-col gap-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Чей график" required>
                {(control) => (
                  <OptionSelect
                    {...control}
                    placeholder="Выберите"
                    value={groupKey}
                    onValueChange={(next) => { setGroupKey(next); reset(); }}
                    options={groups.map((g) => ({ value: g.key, label: g.name }))}
                  />
                )}
              </Field>
              <Field label="Месяц" hint={roster.days[0].month === null ? "В сообщении месяца нет — проверьте" : undefined}>
                {(control) => (
                  <MonthPicker
                    id={control.id}
                    aria-describedby={control["aria-describedby"]}
                    variant="field"
                    prefix=""
                    min={addDays(today, -365).slice(0, 7)}
                    max={addDays(today, 365).slice(0, 7)}
                    value={month ?? rosterMonth(roster.days, today)}
                    onChange={(next) => { setMonth(next); reset(); }}
                  />
                )}
              </Field>
            </div>

            {(roster.unread.length > 0 || missing.length > 0) && (
              <ul className="space-y-1.5 rounded-lg bg-amber-500/10 px-3 py-2.5 text-sm text-amber-700 dark:text-amber-400">
                {missing.length > 0 && (
                  <li>В сообщении нет {pluralRu(missing.length, "дня", "дней", "дней")}: {missing.map((d) => dayLabel(d)).join(", ")}</li>
                )}
                {roster.unread.map((line) => <li key={line} className="break-words">Не прочитано: «{line}»</li>)}
              </ul>
            )}

            {unclear.length > 0 && (
              <DrawerSection title="Проверьте имена" description="Выбор действует на все дни списка.">
                <div className="space-y-3">
                  {unclear.map((n) => {
                    const options = matches.get(n)?.options ?? [];
                    return (
                      <div key={n} className="grid gap-1.5 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] sm:items-center sm:gap-3">
                        <div className="min-w-0 text-sm">
                          <span className="break-words font-medium">«{n}»</span>
                          {!personOf(n) && (
                            <span className="block text-xs text-amber-700 dark:text-amber-400">
                              {options.length ? `Подходят: ${options.map((id) => personName(id)).join(", ")}` : "Такого сотрудника нет"}
                            </span>
                          )}
                        </div>
                        <EmployeePicker
                          data={data}
                          value={personOf(n)}
                          onChange={(next) => setChosen((prev) => ({ ...prev, [n]: next }))}
                        />
                      </div>
                    );
                  })}
                </div>
              </DrawerSection>
            )}

            {group ? (
              <DrawerSection
                title="Смены"
                description={same ? `Уже в графике: ${same}. Их не трогаем.` : undefined}
              >
                <div className="divide-y divide-border">
                  <div className="flex items-center gap-2 pb-2 text-xs text-muted-foreground">
                    <span className="w-12 shrink-0" />
                    {group.templates.map((t) => <span key={t.id} className="min-w-0 flex-1 break-words first-letter:uppercase">{label(t)}</span>)}
                    {group.templates.length === 2 && <span className="w-8 shrink-0" />}
                  </div>
                  {rows.map((row) => {
                    const ids = Object.keys(row.cells);
                    return (
                      <div key={row.key} className="py-2">
                        <div className="flex items-start gap-2">
                          <span className="w-12 shrink-0 pt-1.5 text-sm leading-tight tabular-nums">
                            <span className="font-medium">{Number(row.key.slice(8))}.{row.key.slice(5, 7)}</span>
                            {row.date && <span className="block text-xs text-muted-foreground">{DAY_NAMES[isoWeekday(row.date) - 1]}</span>}
                          </span>
                          {row.date && group.templates.map((t) => {
                            if (!(t.id in row.cells))
                              return <span key={t.id} className="min-w-0 flex-1 pt-2.5 text-xs text-muted-foreground">нет смены</span>;
                            const state = row.states[t.id];
                            return (
                              <div key={t.id} className="min-w-0 flex-1">
                                <EmployeePicker
                                  compact
                                  data={data}
                                  value={row.cells[t.id]}
                                  emptyLabel="Никого"
                                  placeholder={row.written[t.id] ? `«${row.written[t.id]}»` : "—"}
                                  attention={!!row.written[t.id]}
                                  label={`${dayLabel(row.date!)}, ${label(t)}`}
                                  onChange={(next) => setCell(row.date!, { [t.id]: next })}
                                />
                                <CellNote state={state} written={!!row.written[t.id]} personName={personName} />
                              </div>
                            );
                          })}
                          {group.templates.length === 2 && (
                            <span className="w-8 shrink-0">
                              {ids.length === 2 && ids.some((id) => row.cells[id] || row.written[id]) && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="touch-target size-8 text-muted-foreground"
                                  aria-label={`Поменять местами: ${dayLabel(row.date!)}`}
                                  data-tip="Поменять местами"
                                  onClick={() => swap(row.date!, ids)}
                                >
                                  <ArrowLeftRight className="size-4" />
                                </Button>
                              )}
                            </span>
                          )}
                        </div>
                        {row.notes.map((note) => (
                          <p key={note} className="mt-1 break-words pl-14 text-xs text-amber-700 dark:text-amber-400">{note}</p>
                        ))}
                      </div>
                    );
                  })}
                </div>
              </DrawerSection>
            ) : (
              <p className="text-sm text-muted-foreground">
                {groups.length ? "Выберите, чей это график, — покажем смены по дням." : "Сначала создайте шаблоны смен: по ним ставятся смены из списка."}
              </p>
            )}
            {errorLine}
          </div>
        ) : (
          <>
            {restored && <p role="status" className="text-sm text-amber-700 dark:text-amber-400">{RESTORED_TEXT}</p>}
            <Field label="Сообщение" hint="Текст прочитает нейросеть DeepSeek. Список сотрудников ей не передаётся.">
              {(control) => (
                <Textarea
                  {...control}
                  autoFocus
                  value={text}
                  maxLength={MAX_ROSTER_TEXT}
                  disabled={busy === "read"}
                  onChange={(e) => setText(e.target.value)}
                  placeholder={"1.01 Анна\n2.01 Олег, Анна\n3.01 Олег"}
                  className="min-h-[min(420px,50dvh)]"
                />
              )}
            </Field>
            {busy === "read" && <p role="status" className="text-sm text-muted-foreground">Обычно это занимает несколько секунд.</p>}
            {errorLine}
          </>
        )}
      </EditDrawer>
      {dialog}
    </>
  );
}

function CellNote({ state, written, personName }: {
  state: CellState | undefined;
  written: boolean;
  personName: (key: string | null) => string;
}) {
  if (written) return <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">выберите, кто это</p>;
  if (!state || state.kind === "empty" || state.kind === "create") return null;
  if (state.kind === "same") return <p className="mt-1 text-xs text-muted-foreground">уже в графике</p>;
  const text =
    state.kind === "taken"
      ? state.by ? `место занято: ${personName(state.by)}` : "здесь открытая смена"
      : state.kind === "busy"
        ? "уже есть смена в этот день"
        : "указан дважды";
  return <p className="mt-1 break-words text-xs text-amber-700 dark:text-amber-400">{text}</p>;
}
