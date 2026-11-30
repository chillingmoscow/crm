"use client";
import { useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, CheckCheck, Combine, Split } from "lucide-react";
import { toast } from "sonner";
import { PageFrame } from "@/components/shared/page-frame";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { TablePageHeader } from "@/components/shared/table";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { EMPTY, GuestAvatar, guestBirthday } from "@/components/crm/guest-card";
import { formatDateCell } from "@/lib/format/date";
import { formatPhoneDisplay } from "@/lib/format/phone";
import { countRu } from "@/lib/format/plural";
import { splitContacts } from "@/lib/guests/options";
import type { GuestDuplicate, GuestDuplicateList, GuestDuplicateSide } from "@/lib/guests/types";
import { decideGuestDuplicate, loadGuestDuplicates } from "../actions";

const crumbs = [{ label: "CRM" }, { label: "Гости", href: "/crm/guests" }, { label: "Разбор дублей" }];

const sourceLabel: Record<GuestDuplicate["source"], string> = {
  notion: "Перенос из Notion",
  phone_conflict: "Совпал телефон",
};

const nameOf = (g: GuestDuplicateSide) => g.data.name?.trim() || "Без имени";
/** Та же пара тех же двух гостей: слияние могло перевести пару на другого. */
const samePair = (x: GuestDuplicate, y: GuestDuplicate) => x.id === y.id && x.a.id === y.a.id && x.b.id === y.b.id;
const NO_CONNECTION = "Нет связи с сервером. Повторите";

type Busy = { id: string; action: "merge" | "keep" } | null;
type MergeTarget = { pair: GuestDuplicate; keep: GuestDuplicateSide; other: GuestDuplicateSide };

/**
 * «Разбор дублей»: пары карточек, похожих на одного человека. По паре — оставить
 * левую или правую карточку (вторая объединяется в неё и уходит в архив) или
 * отметить «Разные люди». После решения список перечитывается серверным действием
 * в состояние, а не `revalidatePath` (CLAUDE.md, «Запись адреса…»).
 */
export function DuplicatesClient({
  initial,
  initialError,
}: {
  initial: GuestDuplicateList | null;
  initialError: string | null;
}) {
  const [list, setList] = useState(initial);
  const [loadError, setLoadError] = useState(initialError);
  const [reloading, setReloading] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [merge, setMerge] = useState<MergeTarget | null>(null);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [pairError, setPairError] = useState<{ id: string; text: string } | null>(null);
  // Ключ запроса на решение: повтор того же решения после сбоя сети — тот же ключ,
  // база вернёт прежний ответ, а не выполнит слияние дважды.
  const requests = useRef(new Map<string, string>());
  const requestFor = (key: string) => {
    let id = requests.current.get(key);
    if (!id) {
      id = crypto.randomUUID();
      requests.current.set(key, id);
    }
    return id;
  };

  // Перечитывания могут перекрыться (после решения и по «Повторить»): в состояние
  // попадает только последнее.
  const reloadSeq = useRef(0);
  /** Свежий список в состояние; возвращает его (null — не удалось прочитать). */
  async function reload(): Promise<GuestDuplicateList | null> {
    const seq = ++reloadSeq.current;
    setReloading(true);
    try {
      const r = await loadGuestDuplicates(list?.venueId);
      if (seq !== reloadSeq.current) return null;
      if (!r.ok) {
        setLoadError(r.error);
        return null;
      }
      if (!r.data.canReview) {
        setLoadError("Разбор дублей доступен владельцу");
        return null;
      }
      setList(r.data);
      setLoadError(null);
      return r.data;
    } catch {
      // Сбой сети или новая версия приложения: действие не вернуло ответ.
      if (seq === reloadSeq.current) setLoadError(NO_CONNECTION);
      return null;
    } finally {
      if (seq === reloadSeq.current) setReloading(false);
    }
  }

  async function decide(pair: GuestDuplicate, action: "merge" | "keep", keep: GuestDuplicateSide, other: GuestDuplicateSide) {
    const key = `${pair.id}:${action}:${keep.id}:${other.id}`;
    setBusy({ id: pair.id, action });
    setPairError(null);
    setMergeError(null);
    let error: string;
    try {
      const r = await decideGuestDuplicate({
        id: pair.id,
        action,
        keepId: keep.id,
        otherId: other.id,
        request: requestFor(key),
        venue: list?.venueId,
      });
      if (r.ok) {
        requests.current.delete(key);
        setMerge(null);
        // Решённая пара уходит сразу, свежий список — следом.
        setList((l) => (l ? { ...l, open: Math.max(0, l.open - 1), rows: l.rows.filter((p) => p.id !== pair.id) } : l));
        toast.success(r.data.status === "merged" ? "Карточки объединены" : "Отмечено: разные люди");
        void reload();
        return;
      }
      error = r.error;
    } catch {
      // Ответа нет — решение могло и пройти. Ключ запроса остаётся прежним: повтор
      // вернёт тот же ответ, а не выполнит решение второй раз.
      error = NO_CONNECTION;
    } finally {
      setBusy(null);
    }
    if (action === "merge") setMergeError(error);
    else setPairError({ id: pair.id, text: error });
    // «Пара изменилась» и «уже разобрана» лечатся свежим списком. Если той пары
    // (тех же двух гостей) в нём больше нет, окно со старой парой закрываем, а
    // причину показываем уведомлением.
    const fresh = await reload();
    if (fresh && !fresh.rows.some((p) => samePair(p, pair))) {
      if (action === "merge") setMerge(null);
      setPairError(null);
      // После обрыва связи пара могла уйти и по этому решению — не пугаем «нет связи».
      toast.error(error === NO_CONNECTION ? "Пара уже разобрана" : error);
    }
  }

  const rows = list?.rows ?? [];
  const open = list?.open ?? 0;
  const counter =
    list && open > 0
      ? `Осталось ${countRu(open, "пара", "пары", "пар")}${open > rows.length ? ` · показаны первые ${rows.length}` : ""}`
      : undefined;

  return (
    <PageFrame className="flex min-w-0 flex-col gap-4">
      <Breadcrumbs items={crumbs} />
      <TablePageHeader title="Разбор дублей" subtitle={counter} />

      {loadError && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm"
        >
          <p className="min-w-0 flex-1">{loadError}</p>
          <Button variant="outline" size="sm" className="h-8" disabled={reloading} onClick={() => void reload()}>
            Повторить
          </Button>
        </div>
      )}

      {list && rows.length === 0 ? (
        <EmptyState
          icon={CheckCheck}
          title="Дублей нет"
          description="Все пары похожих гостей разобраны"
          action={
            <Button variant="outline" asChild>
              <Link href="/crm/guests">К списку гостей</Link>
            </Button>
          }
        />
      ) : (
        <div className="flex min-w-0 flex-col gap-4">
          {rows.map((pair) => (
            <PairCard
              key={pair.id}
              pair={pair}
              busy={busy}
              error={pairError?.id === pair.id ? pairError.text : null}
              onKeep={(keep, other) => {
                setMergeError(null);
                setMerge({ pair, keep, other });
              }}
              onDifferent={() => void decide(pair, "keep", pair.a, pair.b)}
            />
          ))}
        </div>
      )}

      <ConfirmDialog
        open={merge !== null}
        onOpenChange={(o) => {
          if (!o && !busy) setMerge(null);
        }}
        icon={Combine}
        destructive
        title="Объединить карточки гостей?"
        description={
          merge
            ? `Карточка «${nameOf(merge.other)}» будет объединена с «${nameOf(merge.keep)}» и уйдёт в архив. Отменить нельзя.`
            : undefined
        }
        confirmLabel="Объединить карточки"
        pendingLabel="Объединяем…"
        busy={busy?.action === "merge"}
        error={mergeError}
        onConfirm={() => {
          if (merge) void decide(merge.pair, "merge", merge.keep, merge.other);
        }}
      />
    </PageFrame>
  );
}

function PairCard({
  pair,
  busy,
  error,
  onKeep,
  onDifferent,
}: {
  pair: GuestDuplicate;
  busy: Busy;
  error: string | null;
  onKeep: (keep: GuestDuplicateSide, other: GuestDuplicateSide) => void;
  onDifferent: () => void;
}) {
  const locked = busy !== null;
  return (
    <section
      aria-label={`Пара гостей: ${nameOf(pair.a)} и ${nameOf(pair.b)}`}
      className="min-w-0 max-w-[1088px] overflow-hidden rounded-[14px] border bg-card"
    >
      <header className="px-4 pt-4 text-[13px] text-muted-foreground sm:px-5">{sourceLabel[pair.source] ?? ""}</header>
      <div className="grid grid-cols-2 divide-x">
        <Side guest={pair.a} />
        <Side guest={pair.b} />
      </div>
      {error && (
        <p
          role="alert"
          className="mx-4 mb-4 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm sm:mx-5"
        >
          {error}
        </p>
      )}
      <footer className="flex flex-wrap gap-2 border-t px-4 py-4 sm:px-5">
        <Button variant="outline" disabled={locked} onClick={() => onKeep(pair.a, pair.b)}>
          <ArrowLeft className="size-4" aria-hidden />
          Оставить слева
        </Button>
        <Button variant="outline" disabled={locked} onClick={() => onKeep(pair.b, pair.a)}>
          <ArrowRight className="size-4" aria-hidden />
          Оставить справа
        </Button>
        <Button variant="outline" disabled={locked} onClick={onDifferent}>
          <Split className="size-4" aria-hidden />
          {busy?.id === pair.id && busy.action === "keep" ? "Сохраняем…" : "Разные люди"}
        </Button>
      </footer>
    </section>
  );
}

/** Одна карточка пары: то, по чему видно, один ли это человек. */
function Side({ guest }: { guest: GuestDuplicateSide }) {
  const phones = splitContacts(guest.data.contacts).phones.map(formatPhoneDisplay);
  const birthday = guestBirthday(guest);
  const since = formatDateCell(guest.since);
  const profile = [
    guest.data.gender,
    guest.data.work,
    ...(guest.data.personality ?? []),
    ...(guest.data.hobbies ?? []),
  ].filter((v): v is string => !!v && v.trim() !== "");
  return (
    <div className="flex min-w-0 flex-col gap-4 p-4 sm:p-5">
      <div className="flex min-w-0 flex-col items-start gap-3 sm:flex-row sm:items-center">
        <GuestAvatar guest={guest} large zoom />
        <Link
          href={`/crm/guests/${guest.id}`}
          className="min-w-0 max-w-full break-words text-base font-semibold transition-colors hover:text-brand"
        >
          {nameOf(guest)}
        </Link>
      </div>
      <dl className="flex min-w-0 flex-col gap-3">
        <Fact label="Телефон">{phones.length ? phones.join(", ") : EMPTY}</Fact>
        <Fact label="Группа Quick Resto">
          {guest.data.groupTitle ?? (guest.qrId != null ? "Без группы" : EMPTY)}
        </Fact>
        <Fact label="С нами с">{since ?? EMPTY}</Fact>
        <Fact label="Визиты">{guest.visits > 0 ? countRu(guest.visits, "визит", "визита", "визитов") : "не было"}</Fact>
        <Fact label="День рождения">{birthday === "—" ? EMPTY : birthday}</Fact>
        <Fact label="Анкета">{profile.length ? profile.join(", ") : EMPTY}</Fact>
      </dl>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm">{children}</dd>
    </div>
  );
}
