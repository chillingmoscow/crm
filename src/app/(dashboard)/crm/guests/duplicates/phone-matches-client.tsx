"use client";
import { useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, CheckCheck, Combine, CreditCard, Split } from "lucide-react";
import { toast } from "sonner";
import { PageFrame } from "@/components/shared/page-frame";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { TablePageHeader } from "@/components/shared/table";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { EmptyState } from "@/components/ui/empty-state";
import { EMPTY, forgetPrefetchedGuests, GuestAvatar, guestBirthday } from "@/components/crm/guest-card";
import { formatDateCell } from "@/lib/format/date";
import { formatRub } from "@/components/shared/money";
import { formatPhoneDisplay } from "@/lib/format/phone";
import { countRu } from "@/lib/format/plural";
import { splitContacts } from "@/lib/guests/options";
import type { GuestPhoneMatch, GuestPhoneMatchList, GuestPhoneMatchSide, GuestQrCard } from "@/lib/guests/types";
import { loadGuestPhoneMatches, markGuestsNotDuplicate, mergeGuests } from "../actions";

const crumbs = [{ label: "CRM" }, { label: "Гости", href: "/crm/guests" }, { label: "Совпадения телефона" }];

const nameOf = (g: GuestPhoneMatchSide) => g.data.name?.trim() || "Без имени";
/** Пара определяется двумя гостями: её не хранят, а считают заново. */
const pairKey = (p: GuestPhoneMatch) => `${p.a.id}:${p.b.id}`;
const NO_CONNECTION = "Нет связи с сервером. Повторите";

type Busy = { key: string; action: "merge" | "keep" } | null;
type MergeTarget = { pair: GuestPhoneMatch; keep: GuestPhoneMatchSide; other: GuestPhoneMatchSide };

/**
 * «Совпадения телефона»: пары карточек, где у второй тот же номер, что уже записан у
 * первой (или номер не записан ни у кого — тогда слева самая ранняя карточка). Пары,
 * где у обоих карта Quick Resto, идут первыми и подсвечены: объединять их нельзя, только
 * сравнить карты или отметить «Разные люди». По паре — оставить левую или правую карточку (вторая объединяется в неё и
 * уходит в архив) или отметить «Разные люди». После решения список перечитывается
 * серверным действием в состояние, а не `revalidatePath` (CLAUDE.md, «Запись адреса…»).
 */
export function PhoneMatchesClient({
  initial,
  initialError,
}: {
  initial: GuestPhoneMatchList | null;
  initialError: string | null;
}) {
  const [list, setList] = useState(initial);
  const [loadError, setLoadError] = useState(initialError);
  const [reloading, setReloading] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [merge, setMerge] = useState<MergeTarget | null>(null);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [pairError, setPairError] = useState<{ key: string; text: string } | null>(null);
  // Ключ запроса на объединение: повтор того же решения после сбоя сети — тот же ключ,
  // база вернёт прежний ответ, а не объединит дважды.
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
  async function reload(): Promise<GuestPhoneMatchList | null> {
    const seq = ++reloadSeq.current;
    setReloading(true);
    try {
      const r = await loadGuestPhoneMatches(list?.venueId);
      if (seq !== reloadSeq.current) return null;
      if (!r.ok) {
        setLoadError(r.error);
        return null;
      }
      if (!r.data.canReview) {
        setLoadError("Совпадения телефона доступны владельцу");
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

  async function decide(pair: GuestPhoneMatch, action: "merge" | "keep", keep: GuestPhoneMatchSide, other: GuestPhoneMatchSide) {
    const key = pairKey(pair);
    const requestKey = `${keep.id}:${other.id}`;
    setBusy({ key, action });
    setPairError(null);
    setMergeError(null);
    let error: string;
    try {
      const r =
        action === "merge"
          ? await mergeGuests({ venue: list?.venueId, keep: keep.id, drop: other.id, request: requestFor(requestKey) })
          : await markGuestsNotDuplicate({ venue: list?.venueId, a: pair.a.id, b: pair.b.id });
      if (r.ok) {
        requests.current.delete(requestKey);
        setMerge(null);
        // Карточки изменились: предзагруженные «Резервами» при наведении уже старые.
        if (action === "merge") forgetPrefetchedGuests();
        // Решённая пара уходит сразу, свежий список — следом.
        setList((l) =>
          l
            ? {
                ...l,
                open: Math.max(0, l.open - 1),
                bothCards: Math.max(0, l.bothCards - (pair.bothCards ? 1 : 0)),
                rows: l.rows.filter((p) => pairKey(p) !== key),
              }
            : l,
        );
        toast.success(action === "merge" ? "Карточки объединены" : "Отмечено: разные люди");
        void reload();
        return;
      }
      error = r.error;
    } catch {
      // Ответа нет — решение могло и пройти. Ключ запроса остаётся прежним: повтор
      // вернёт тот же ответ, а не выполнит объединение второй раз.
      error = NO_CONNECTION;
    } finally {
      setBusy(null);
    }
    if (action === "merge") setMergeError(error);
    else setPairError({ key, text: error });
    // Пару могли разобрать с другого устройства или объединить карточку со страницы
    // гостя. Если тех же двух гостей в свежем списке нет, окно со старой парой
    // закрываем, а причину показываем уведомлением.
    const fresh = await reload();
    if (fresh && !fresh.rows.some((p) => pairKey(p) === key)) {
      if (action === "merge") setMerge(null);
      setPairError(null);
      // После обрыва связи пара могла уйти и по этому решению — не пугаем «нет связи».
      toast.error(error === NO_CONNECTION ? "Пара уже разобрана" : "Пара изменилась — список обновлён");
    }
  }

  const rows = list?.rows ?? [];
  const open = list?.open ?? 0;
  const both = list?.bothCards ?? 0;
  const counter =
    list && open > 0
      ? [
          `Осталось ${countRu(open, "пара", "пары", "пар")}`,
          both > 0 ? `из них с двумя картами Quick Resto — ${both}` : null,
          open > rows.length ? `показаны первые ${rows.length}` : null,
        ]
          .filter(Boolean)
          .join(", ")
      : undefined;

  return (
    <PageFrame className="flex min-w-0 flex-col gap-4">
      <Breadcrumbs items={crumbs} />
      <TablePageHeader title="Совпадения телефона" subtitle={counter} />

      {loadError && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm"
        >
          <p className="min-w-0 flex-1">{loadError}</p>
          <Button variant="outline" size="sm" className="h-8 [@media(pointer:coarse)]:h-10" disabled={reloading} onClick={() => void reload()}>
            Повторить
          </Button>
        </div>
      )}

      {list && rows.length === 0 ? (
        <EmptyState
          icon={CheckCheck}
          title="Совпадений нет"
          description="Новые пары появятся сами, если у гостя окажется телефон, уже записанный у другого"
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
              key={pairKey(pair)}
              pair={pair}
              busy={busy}
              error={pairError?.key === pairKey(pair) ? pairError.text : null}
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
  pair: GuestPhoneMatch;
  busy: Busy;
  error: string | null;
  onKeep: (keep: GuestPhoneMatchSide, other: GuestPhoneMatchSide) => void;
  onDifferent: () => void;
}) {
  const locked = busy !== null;
  return (
    <section
      aria-label={`Пара гостей: ${nameOf(pair.a)} и ${nameOf(pair.b)}`}
      className={cn(
        "min-w-0 max-w-[1088px] overflow-hidden rounded-[14px] border bg-card",
        pair.bothCards && "border-amber-500/50",
      )}
    >
      {pair.bothCards && (
        <div className="flex items-start gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm sm:px-5">
          <CreditCard className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden />
          {pair.a.qrCard && pair.b.qrCard ? (
            <p className="min-w-0">
              <span className="font-medium">У обоих карта Quick Resto.</span> Объединить такие карточки нельзя: сравните
              чеки по картам. Лишнюю карту удалим отдельно, а если это разные люди — отметьте пару.
            </p>
          ) : (
            // Условие базы шире, чем видно здесь: карта в другом заведении или уже пропавшая из Quick Resto.
            <p className="min-w-0">
              <span className="font-medium">У обоих есть карта Quick Resto.</span> Здесь видны не обе: карта может быть в
              другом заведении или уже пропасть из Quick Resto. Объединить такие карточки нельзя. Лишнюю карту удалим
              отдельно, а если это разные люди — отметьте пару.
            </p>
          )}
        </div>
      )}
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
      {/* На телефоне кнопки во всю ширину столбиком: подписи не обрезаются, нажимать удобно. */}
      <footer className="flex flex-col gap-2 border-t px-4 py-4 sm:flex-row sm:flex-wrap sm:px-5">
        {/* Две карты Quick Resto база объединить не даст — кнопок объединения нет. */}
        {!pair.bothCards && (
          <>
            <Button variant="outline" className="w-full sm:w-auto" disabled={locked} onClick={() => onKeep(pair.a, pair.b)}>
              <ArrowLeft className="size-4" aria-hidden />
              Оставить слева
            </Button>
            <Button variant="outline" className="w-full sm:w-auto" disabled={locked} onClick={() => onKeep(pair.b, pair.a)}>
              <ArrowRight className="size-4" aria-hidden />
              Оставить справа
            </Button>
          </>
        )}
        <Button variant="outline" className="w-full sm:w-auto" disabled={locked} onClick={onDifferent}>
          <Split className="size-4" aria-hidden />
          {busy?.key === pairKey(pair) && busy.action === "keep" ? "Сохраняем…" : "Разные люди"}
        </Button>
      </footer>
    </section>
  );
}

/** Одна карточка пары: то, по чему видно, один ли это человек. */
function Side({ guest }: { guest: GuestPhoneMatchSide }) {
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
          className="min-w-0 max-w-full hyphens-auto break-words text-base font-semibold transition-colors hover:text-brand"
        >
          {nameOf(guest)}
        </Link>
      </div>
      <dl className="flex min-w-0 flex-col gap-3">
        <Fact label="Телефон">{phones.length ? phones.join(", ") : EMPTY}</Fact>
        <Fact label="Группа Quick Resto">
          {guest.data.groupTitle ?? (guest.qrId != null ? "Без группы" : EMPTY)}
        </Fact>
        <Fact label="Карта Quick Resto">{guest.qrCard ? qrCardText(guest.qrCard) : EMPTY}</Fact>
        <Fact label="С нами с">{since ?? EMPTY}</Fact>
        {/* Считаются только резервы (seated/finished): чеки Quick Resto и визиты из Notion сюда не
            входят — подпись «Визиты» вводила бы в заблуждение у гостя с чеками. */}
        <Fact label="Резервы">{guest.visits > 0 ? countRu(guest.visits, "резерв", "резерва", "резервов") : "не было"}</Fact>
        <Fact label="День рождения">{birthday === "—" ? EMPTY : birthday}</Fact>
        <Fact label="Анкета">{profile.length ? profile.join(", ") : EMPTY}</Fact>
      </dl>
    </div>
  );
}

/** «№ 3378, 2 чека на 8 330 ₽, последний 5 июн 2022» или «№ 963, чеков не было». */
function qrCardText(card: GuestQrCard) {
  if (card.checks === 0) return `№ ${card.qrId}, чеков не было`;
  const last = card.lastCheckAt ? formatDateCell(card.lastCheckAt) : null;
  return `№ ${card.qrId}, ${countRu(card.checks, "чек", "чека", "чеков")} на ${formatRub(card.turnover)}${last ? `, последний ${last}` : ""}`;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm">{children}</dd>
    </div>
  );
}
