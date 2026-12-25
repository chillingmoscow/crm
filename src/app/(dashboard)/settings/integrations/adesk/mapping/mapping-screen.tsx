"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { ProfileTabsList, Tabs, TabsTrigger } from "@/components/ui/tabs";
import { Combobox, type ComboboxOption } from "@/components/finance/combobox";
import { CardSection, CardTable } from "@/components/shared/card-table";
import { ConfirmDialog, type DialogConsequence } from "@/components/shared/confirm-dialog";
import { SaveBar } from "@/components/shared/save-bar";
import { SegmentSwitch } from "@/components/shared/segment-switch";
import { actionErrorMessage, unwrapAction } from "@/lib/actions/result";
import { deploySafe, useDeployDraft, useRestoredDraft } from "@/lib/deploy/client";
import { RESTORED_TEXT } from "@/lib/deploy/failure";
import { formatDateCell } from "@/lib/format/date";
import { countRu } from "@/lib/format/plural";
import type { MappingData, MappingOption, MappingRow } from "@/lib/integrations/adesk/links";
import { followChoice, groupChoices, needsLook, type Choice, type LinkKind, type Reason } from "@/lib/integrations/adesk/mapping";
import { cn } from "@/lib/utils";
import { IntegrationLayout, IntegrationNotice, IntegrationStatus, IntegrationWarning } from "../../_components/integration-layout";
import { readAdeskMapping, saveAdeskMapping as saveRaw } from "../actions";

const saveAdeskMapping = deploySafe(saveRaw);
const DRAFT = "adesk.mapping";
const PAGE = 50;

const KINDS: Record<LinkKind, { title: string; none: string; of: string; many: [string, string, string]; found: string }> = {
  contractor: { title: "Контрагенты", none: "Без контрагента", of: "контрагентов", many: ["контрагент", "контрагента", "контрагентов"], found: "Контрагент не найден" },
  category: { title: "Статьи", none: "Без статьи", of: "статей", many: ["статья", "статьи", "статей"], found: "Статья не найдена" },
  account: { title: "Счета", none: "", of: "счетов", many: ["счёт", "счёта", "счетов"], found: "Счёт не найден" },
};
const REASON: Record<Reason, string> = {
  inn: "Совпал ИНН",
  name: "Совпало название",
  loose: "Название совпало не полностью, проверьте",
  many: "Подходят несколько, выберите сами",
  unread: "ИНН не прочитан, проверьте в Adesk",
  stale: "Прежняя пара больше не подходит, проверьте",
  payout: "Сюда уходят выплаты в Adesk, проверьте",
  alias: "Совпала часть названия, проверьте",
  similar: "Похожее название, проверьте",
  new: "",
};

/** Правка помнит, что было в строке: по этому видно, что её тем временем решили в другом месте. */
type Edits = Record<string, { choice: Choice; was: string }>;
const keyOf = (r: Pick<MappingRow, "kind" | "adesk_id">) => `${r.kind}:${r.adesk_id}`;
const stateOf = (r: MappingRow) => (r.linked ? String(r.choice) : "pending");

/**
 * Правки поверх свежих данных. Строку уже сохранили иначе, её больше нет, или выбранной записи нет —
 * правка снимается: молча поверх чужого решения не пишем.
 */
function keepEdits(edits: Edits, data: MappingData): { edits: Edits; dropped: number } {
  const rows = new Map(data.rows.map(r => [keyOf(r), r]));
  const live = new Set(data.ours.filter(o => o.live).map(o => o.id));
  const kept = Object.entries(edits).filter(([key, e]) => {
    const row = rows.get(key);
    if (!row || stateOf(row) !== e.was) return false;
    if (e.choice.startsWith("id:")) return live.has(e.choice.slice(3));
    return e.choice === "none" || rows.has(`${row.kind}:${e.choice.slice(4)}`);
  });
  return { edits: Object.fromEntries(kept), dropped: Object.keys(edits).length - kept.length };
}

/** Выбор каждой строки с учётом правок. Повторы берут его у главной записи, поэтому правка главной меняет и их. */
function choicesOf(data: MappingData, edits: Edits): Map<string, Choice | null> {
  const own = new Map(data.rows.map(r => [keyOf(r), edits[keyOf(r)]?.choice ?? r.choice]));
  return new Map(data.rows.map(r => [keyOf(r), followChoice(r.adesk_id, id => own.get(`${r.kind}:${id}`))]));
}

/** Сначала то, что надо проверить, затем объединения, затем остальное; одна группа — рядом. Правка порядок не меняет. */
function arrange(rows: MappingRow[]): MappingRow[] {
  const groups = new Map<string, MappingRow[]>();
  for (const r of rows) { const key = r.choice ?? keyOf(r); groups.set(key, [...(groups.get(key) ?? []), r]); }
  const weight = (g: MappingRow[]) => (!g[0].choice ? -1 : g.some(r => r.reason && needsLook(r.reason)) ? 0 : g.length > 1 ? 1 : 2);
  const total = (g: MappingRow[]) => g.reduce((s, r) => s + r.operations, 0);
  return [...groups.entries()].sort(([a, x], [b, y]) => Number(a === "none") - Number(b === "none") || weight(x) - weight(y) || total(y) - total(x)).flatMap(([, g]) => g);
}

/** Что произойдёт при сохранении — числами. */
function consequences(kind: LinkKind, rows: { adesk_id: number; choice: Choice }[], waiting: number): DialogConsequence[] {
  const groups = groupChoices(rows);
  const fresh = groups.filter(g => g.choice.startsWith("new:"));
  const ours = groups.filter(g => g.choice.startsWith("id:"));
  const size = (list: typeof groups) => list.reduce((s, g) => s + g.adesk_ids.length, 0);
  const list: DialogConsequence[] = [
    { text: "Свяжутся с теми, что уже есть в Sheerly", count: size(ours), kind: "keep" },
    { text: "Создадутся в Sheerly", count: fresh.length, kind: "info" },
    { text: "Повторы, которые войдут в созданные", count: size(fresh) - fresh.length, kind: "info" },
    { text: `Останутся ${KINDS[kind].none.toLowerCase()}`, count: size(groups.filter(g => g.choice === "none")), kind: "unlink" },
    { text: "Останутся ждать решения: пара не выбрана", count: waiting, kind: "info" },
  ];
  return [...list.filter(c => c.count),
    ...(kind === "account" ? [{ text: "Если платить с этих счетов зарплату, выплаты уйдут и в Adesk", kind: "info" as const }] : []), { text: kind === "account" ? "Операции и остатки имеющихся счетов не изменятся" : "Операции и остатки не изменятся", kind: "keep" }];
}

export function MappingScreen({ initial }: { initial: MappingData }) {
  const [data, setData] = useState(initial);
  const [kind, setKind] = useState<LinkKind>("contractor");
  const [filter, setFilter] = useState<"pending" | "ready">("pending");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [edits, setEdits] = useState<Edits>({});
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState<"all" | "edits" | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState(false);

  const dirty = Object.keys(edits).length > 0;
  const latest = useRef(edits), free = useRef(true);
  useEffect(() => { latest.current = edits; free.current = !saving && !confirming; });
  useDeployDraft(DRAFT, dirty, edits);
  const [restored, dropRestored] = useRestoredDraft<Edits>(DRAFT);
  useEffect(() => {
    if (!restored) return;
    dropRestored();
    setEdits(keepEdits(restored, initial).edits);
    setNote(true);
  }, [restored, dropRestored, initial]);

  /** Свежие данные на экран: чужие решения показываем, свои несовместимые правки снимаем и говорим об этом. */
  const accept = useCallback((fresh: MappingData) => {
    const next = keepEdits(latest.current, fresh);
    setData(fresh);
    if (next.dropped) {
      setEdits(next.edits);
      toast.warning(`Эти записи уже изменили. Снято ваших правок: ${next.dropped}, проверьте список`);
    }
  }, []);

  // Пока грузятся ИНН, список обновляется сам: иначе «Сохранить» не включилась бы до перезагрузки.
  const waiting = data.waiting > 0, idle = !saving && !confirming;
  useEffect(() => {
    if (!waiting || !idle) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void readAdeskMapping().then(r => { const fresh = unwrapAction(r); if (fresh && free.current) accept(fresh); }).catch(() => {});
    }, 60_000);
    return () => clearInterval(timer);
  }, [waiting, idle, accept]);

  const choices = useMemo(() => choicesOf(data, edits), [data, edits]);
  const choiceOf = (r: MappingRow) => choices.get(keyOf(r)) ?? null;
  const changed = (r: MappingRow) => choiceOf(r) !== r.choice;
  /** Сохранять и то, что правкой только подтвердили: иначе правка осталась бы висеть. */
  const touched = (r: MappingRow) => keyOf(r) in edits || changed(r);
  const ofKind = useMemo(() => data.rows.filter(r => r.kind === kind), [data, kind]);
  const pending = useMemo(() => arrange(ofKind.filter(r => !r.linked)), [ofKind]);
  const ready = useMemo(() => ofKind.filter(r => r.linked), [ofKind]);
  const left = (k: LinkKind) => data.rows.filter(r => r.kind === k && !r.linked).length;
  const look = pending.filter(r => r.reason && needsLook(r.reason) && !changed(r)).length;
  const ours = useMemo(() => new Map(data.ours.map(o => [o.id, o])), [data]);
  const names = useMemo(() => new Map(ofKind.map(r => [r.adesk_id, r])), [ofKind]);

  const list = filter === "pending" ? pending : ready;
  const q = query.trim().toLocaleLowerCase("ru");
  const found = q ? list.filter(r => {
    const c = choiceOf(r) ?? "", target = c.startsWith("id:") ? ours.get(c.slice(3))?.name : c.startsWith("new:") ? names.get(Number(c.slice(4)))?.name : "";
    return `${r.name} ${r.inn ?? ""} ${target ?? ""}`.toLocaleLowerCase("ru").includes(q);
  }) : list;
  const shown = found.slice(0, limit);

  const show = (next: { kind?: LinkKind; filter?: "pending" | "ready" }) => {
    if (next.kind) setKind(next.kind);
    setFilter(next.filter ?? (next.kind && left(next.kind) === 0 ? "ready" : "pending"));
    setQuery(""); setLimit(PAGE);
  };
  const choose = (row: MappingRow, choice: Choice) => {
    const next = { ...edits };
    if (choice === row.choice) delete next[keyOf(row)]; else next[keyOf(row)] = { choice, was: stateOf(row) };
    setEdits(next);
    const after = choicesOf(data, next);
    const moved = ofKind.filter(r => r !== row && after.get(keyOf(r)) !== choiceOf(r)).length;
    if (moved) toast.info(`Вместе с «${row.name}» изменены её повторы: ${moved}`);
  };

  // Другие новые записи этого списка: к ним можно присоединить повтор.
  const leaders = [...new Set(ofKind.map(choiceOf).filter((c): c is Choice => !!c?.startsWith("new:")))].map(c => names.get(Number(c.slice(4)))).filter((r): r is MappingRow => !!r);
  const optionsFor = (r: MappingRow): ComboboxOption[] => {
    const option = (value: Choice, label: string, inn: string | null, extra?: string): ComboboxOption => {
      const other = !!r.inn && !!inn && r.inn !== inn;
      return { value, label, disabled: other, hint: other ? `Другой ИНН ${inn}` : [extra, inn ? `ИНН ${inn}` : ""].filter(Boolean).join(", ") || undefined, keywords: inn ? [inn] : undefined };
    };
    const current = choiceOf(r);
    const fits = (o: MappingOption) => o.kind === kind && o.group === r.group && ((o.live && o.free) || current === `id:${o.id}`);
    return [
      option(`new:${r.adesk_id}`, `Создать «${r.name}»`, r.inn),
      ...(kind === "account" ? [] : [option("none", KINDS[kind].none, null)]),
      ...data.ours.filter(fits).map(o => option(`id:${o.id}`, o.name, o.inn, o.live ? "" : "В архиве")),
      ...(kind === "account" ? [] : leaders.filter(l => l.adesk_id !== r.adesk_id && l.group === r.group && choiceOf(l) === `new:${l.adesk_id}`).map(l => option(`new:${l.adesk_id}`, `Вместе с «${l.name}»`, l.inn, "Новая запись"))),
    ];
  };

  const withChoice = (rows: MappingRow[]) => rows.flatMap(r => { const choice = choiceOf(r); return choice ? [{ adesk_id: r.adesk_id, choice }] : []; });
  const edited = (k: LinkKind) => data.rows.filter(r => r.kind === k && touched(r));
  /** «Вместе с Л» сохраняется вместе с самой Л и остальными её повторами: иначе создавать было бы не из чего. */
  const editedGroups = (k: LinkKind) => {
    const fresh = new Set(edited(k).map(choiceOf).filter(c => c?.startsWith("new:")));
    return data.rows.filter(r => r.kind === k && (touched(r) || fresh.has(choiceOf(r))));
  };
  const savable = (Object.keys(KINDS) as LinkKind[]).filter(k => edited(k).length && !(k === "contractor" && waiting));

  const send = async (what: "all" | "edits") => {
    setSaving(what); setError("");
    let version = data.version, linked = 0, failed = "";
    try {
      for (const k of what === "all" ? [kind] : savable) {
        const rows = withChoice(what === "all" ? data.rows.filter(r => r.kind === k && (!r.linked || touched(r))) : editedGroups(k));
        if (!rows.length) continue;
        linked += unwrapAction(await saveAdeskMapping({ version, kind: k, rows })).linked;
        version += 1;
        const rest = Object.fromEntries(Object.entries(latest.current).filter(([key]) => !key.startsWith(`${k}:`)));
        latest.current = rest;
        setEdits(rest);
      }
      setConfirming(false); setNote(false);
      toast.success(`Сохранено: ${countRu(linked, "запись", "записи", "записей")}`);
    } catch (e) {
      failed = actionErrorMessage(e, "Не удалось сохранить соответствие");
    }
    // И после отказа: соответствие могли изменить в другой вкладке, а ответ — потеряться после записи.
    let moved = false;
    try {
      const fresh = unwrapAction(await readAdeskMapping());
      if (fresh) {
        moved = fresh.version !== version;
        accept(fresh);
        if (what === "all" && !fresh.rows.some(r => r.kind === kind && !r.linked)) setFilter("ready");
      }
    } catch { /* данные останутся прежними, база не примет сохранение со старой версией */ }
    if (failed) {
      // Список под окном уже другой: подтверждать старые числа нельзя.
      if (moved) setConfirming(false);
      if (what === "all" && !moved) setError(failed); else toast.error(failed);
    }
    setSaving(null);
  };

  const saveRows = ofKind.filter(r => !r.linked || touched(r)), chosen = withChoice(saveRows);
  const contractorsWait = waiting && edited("contractor").length > 0;
  const total = data.rows.filter(r => !r.linked).length;

  return <IntegrationLayout provider="adesk" title="Соответствие с Adesk"
    status={<IntegrationStatus tone={total ? "warning" : "success"}>{total ? `Ждут решения: ${total}` : "Всё разобрано"}</IntegrationStatus>}
    actions={<Button asChild variant="outline"><Link href="/settings/integrations/adesk"><ArrowLeft className="size-4" />К интеграции</Link></Button>}>
    {note ? <IntegrationWarning>{RESTORED_TEXT}</IntegrationWarning> : null}
    <Tabs value={kind} onValueChange={v => show({ kind: v as LinkKind })}>
      <ProfileTabsList>{(Object.keys(KINDS) as LinkKind[]).map(k => <TabsTrigger key={k} value={k}>{KINDS[k].title}{left(k) ? <span className="ml-1.5 tabular-nums text-muted-foreground">{left(k)}</span> : null}</TabsTrigger>)}</ProfileTabsList>
    </Tabs>

    {kind === "contractor" && waiting && filter === "pending" && pending.length ? <IntegrationWarning>Загружаем ИНН из Adesk, осталось {countRu(data.waiting, "контрагент", "контрагента", "контрагентов")}. Сохранить можно, когда загрузятся все: по ИНН видно, кто уже есть в Sheerly. Страницу можно закрыть</IntegrationWarning> : null}

    <CardSection title={KINDS[kind].title} flush meta={<div className="flex flex-wrap items-center gap-2">
      <SegmentSwitch ariaLabel="Что показать" value={filter} onChange={f => show({ filter: f })} options={[{ value: "pending", label: "Ждут решения" }, { value: "ready", label: "Готовы" }]} />
      {filter === "pending" && pending.length ? <Button disabled={!!saving || !chosen.length || (kind === "contractor" && waiting)} onClick={() => { setError(""); setConfirming(true); }}>Сохранить все</Button> : null}
    </div>}>
      {list.length === 0 ? <EmptyState illustration="empty" title={filter === "pending" ? "Всё разобрано" : "Пока ничего не сохранено"} description={filter === "pending" ? "Новые записи Adesk появятся здесь сами" : "Проверьте предложения и сохраните их"} />
        : <>
          <div className="space-y-3 border-t px-5 py-4">
            {filter === "pending" ? <IntegrationNotice>Мы подобрали пары сами. {look ? `Сначала идут те, что стоит проверить: ${look}. ` : ""}Ничего не создаётся, пока вы не сохраните.{kind === "account" ? " Новый счёт получит начальный остаток из Adesk, история придёт при переносе операций." : ""}</IntegrationNotice> : null}
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input value={query} onChange={e => { setQuery(e.target.value); setLimit(PAGE); }} className="pl-9" placeholder={kind === "contractor" ? "Название или ИНН" : "Название"} aria-label="Поиск" />
            </div>
          </div>
          {shown.length === 0 ? <EmptyState illustration="search" title="Ничего не найдено" action={<Button variant="outline" onClick={() => setQuery("")}>Сбросить поиск</Button>} />
            : <CardTable label={KINDS[kind].title} rows={shown} rowKey={keyOf} columns={[
              { key: "name", label: "В Adesk", title: true, cell: r => <div className="min-w-0"><p className="break-words font-medium">{r.name}</p>{r.note ? <p className="text-xs text-muted-foreground">{r.note}</p> : null}</div> },
              { key: "ours", label: "В Sheerly", title: true, className: "w-[46%]", cell: r => {
                const choice = choiceOf(r), edited = changed(r);
                if (r.kind === "account" && r.linked) return <span className="break-words">{ours.get(choice?.slice(3) ?? "")?.name ?? "—"}</span>;
                const archived = r.linked && !edited && !!choice?.startsWith("id:") && ours.get(choice.slice(3))?.live === false;
                const hint = edited ? "" : archived ? "В Sheerly в архиве, выберите другую запись" : r.reason ? REASON[r.reason] : "";
                return <div className="min-w-0 space-y-1">
                  <Combobox options={optionsFor(r)} value={choice} placeholder="Выберите" onChange={v => { if (v) choose(r, v as Choice); }} disabled={!!saving} ariaLabel={`Соответствие для «${r.name}»`} searchPlaceholder={kind === "contractor" ? "Название или ИНН" : "Название"} emptyText={KINDS[kind].found}
                    triggerClassName="h-auto min-h-9 py-1.5 [&>span]:whitespace-normal [&>span]:break-words" />
                  {edited ? <p className="text-xs text-muted-foreground">Изменено, не сохранено</p> : hint ? <p className={cn("text-xs", archived || needsLook(r.reason!) ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>{hint}</p> : null}
                </div>;
              } },
              { key: "operations", label: "Операций", numeric: true, cell: r => r.operations.toLocaleString("ru-RU") },
              { key: "last", label: "Последняя", numeric: true, cell: r => (r.last_date ? <span className="whitespace-nowrap">{formatDateCell(r.last_date)}</span> : null) },
            ]} />}
          {found.length > shown.length ? <div className="flex justify-center border-t px-5 py-4"><Button variant="outline" onClick={() => setLimit(n => n + PAGE)}>Показать ещё {Math.min(PAGE, found.length - shown.length)}</Button></div> : null}
        </>}
    </CardSection>
    {data.unused ? <IntegrationNotice>Записи Adesk без операций не переносим: {data.unused}</IntegrationNotice> : null}

    <SaveBar dirty={dirty} saving={saving === "edits"} blocked={contractorsWait && !savable.length ? "Контрагентов можно сохранить, когда загрузятся ИНН" : null} notice={contractorsWait && savable.length ? "Контрагенты пока не сохранятся: ИНН ещё загружаются" : null} onSave={() => void send("edits")} onReset={() => { setEdits({}); setNote(false); }} />
    <ConfirmDialog open={confirming} onOpenChange={setConfirming} title={`Сохранить соответствие ${KINDS[kind].of}?`} description={`${countRu(chosen.length, ...KINDS[kind].many)}. ${kind === "account" ? "Связь счёта потом не меняется, проверьте названия" : "Изменить можно и после сохранения"}`}
      confirmLabel="Сохранить" pendingLabel="Сохраняем…" busy={saving === "all"} error={error || undefined}
      consequences={consequences(kind, chosen, saveRows.length - chosen.length)} onConfirm={() => void send("all")} />
  </IntegrationLayout>;
}
