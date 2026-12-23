/**
 * Отметка «оплачено» у проведённой накладной Quick Resto. Порядок: перечитать документ → записать у себя
 * намерение → записать в Quick Resto → перечитать → записать подтверждённое. Quick Resto мог записать и не
 * ответить: тогда намерение остаётся («Проверяем»), его доводит открытие карточки или общий тик.
 *
 * Работает с номером документа Quick Resto, а не с актом: накладную могли внести и там.
 */
import { formatDayMonth } from "../../format/date.ts";
import { MAX_BACKDATE_DAYS, actWhen, whenToMs } from "./form.ts";
import { isAmbiguousQrError, qrErrorText, readUntil, realSleep, type QrDoc, type QrPort } from "./ports.ts";

/** Сценарий, который заводит расход в Adesk, смотрит накладные с датой оплаты за последние дни. */
export const ADESK_DAYS = 6;

export type SupplyPaid = {
  paid: boolean;
  /** Момент оплаты, мс. */
  paidAt: number | null;
  accountId: number | null;
  accountTitle: string | null;
};
export const UNPAID: SupplyPaid = { paid: false, paidAt: null, accountId: null, accountTitle: null };

/** Намерение: что записывали и когда. */
export type PendingPayment = SupplyPaid & { id: string; at: number };
export type PaymentTarget = { qrId: number; known: SupplyPaid; pending: PendingPayment | null };

export type PaymentDeps = {
  port: Pick<QrPort, "read" | "setPayment">;
  /** Записать намерение и вернуть его id; отказывает, если прошлое ещё не разобрано или права нет. */
  begin(wanted: SupplyPaid): Promise<string>;
  /**
   * Записать то, что показал Quick Resto. `intent` — какое намерение этим разобрано (null — отметку
   * изменили прямо там), `own` — оно подтвердилось. Чужое намерение база не тронет.
   */
  finish(state: SupplyPaid & { version: number | null }, intent: string | null, own: boolean): Promise<void>;
  timezone: string;
  now: () => number;
  sleep?: (ms: number) => Promise<void>;
};
export type PaymentOutcome = { state: "done" | "checking"; paid: SupplyPaid };

const WAIT = { attempts: 5, delayMs: 1_000 };
/** Сколько ждём запись, на которую Quick Resto не ответил: позже она уже не появится. */
const PENDING_MS = 2 * 60_000;
export const STILL_CHECKING = "Прошлая отметка оплаты ещё проверяется. Подождите минуту";

export function paymentOf(doc: Record<string, unknown>): SupplyPaid {
  if (doc.paid !== true) return UNPAID;
  const raw = doc.paymentDate;
  const at = typeof raw === "number" ? raw : typeof raw === "string" ? Date.parse(raw) : NaN;
  const account = doc.transactionAccount as { id?: unknown; name?: unknown } | null | undefined;
  return {
    paid: true,
    paidAt: Number.isFinite(at) ? at : null,
    accountId: typeof account?.id === "number" ? account.id : null,
    accountTitle: typeof account?.name === "string" ? account.name.trim() || null : null,
  };
}

const dayOf = (at: number | null, timezone: string) => (at === null ? null : actWhen(at, timezone).date);

/** Та же оплата: счёт и день. Время не вводят, повтор в другую минуту — не новая оплата. */
export function samePayment(a: SupplyPaid, b: SupplyPaid, timezone: string): boolean {
  if (a.paid !== b.paid) return false;
  return !a.paid || (a.accountId === b.accountId && dayOf(a.paidAt, timezone) === dayOf(b.paidAt, timezone));
}

/** Момент оплаты для выбранного дня: полдень заведения, а утром сегодняшнего дня — текущая минута. */
export function paidAtFor(date: string, timezone: string, now: number): number | null {
  const noon = whenToMs({ date, time: "12:00" }, timezone);
  if (noon === null || date > actWhen(now, timezone).date) return null;
  return Math.min(noon, Math.floor(now / 60_000) * 60_000);
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** Что не так с датой оплаты; `today` — день заведения. */
export function paymentDateIssue(date: string, today: string): string | null {
  const days = daysBetween(date, today);
  if (!Number.isFinite(days)) return "Укажите дату оплаты";
  if (days < 0) return "Дата оплаты ещё не наступила";
  if (days > MAX_BACKDATE_DAYS) return "Дата оплаты — не раньше чем год назад";
  return null;
}
/** Дата такая давняя, что сценарий расход уже не заведёт. */
export const missesAdesk = (date: string, today: string) => daysBetween(date, today) > ADESK_DAYS;

const stateOf = (doc: QrDoc, title: string | null = null) => {
  const paid = paymentOf(doc);
  return {
    ...paid,
    accountTitle: paid.paid ? (paid.accountTitle ?? title) : null,
    version: typeof doc.version === "number" ? doc.version : null,
  };
};

const paidText = (p: SupplyPaid, timezone: string) =>
  [formatDayMonth(dayOf(p.paidAt, timezone)), p.accountTitle].filter(Boolean).join(", ");

/**
 * Сверить нашу запись с Quick Resto: разобрать намерение, исход которого не узнали, и подхватить отметку,
 * которую поставили или сняли прямо там.
 */
export async function settleSupplyPayment(deps: PaymentDeps, target: PaymentTarget): Promise<PaymentOutcome> {
  return settle(deps, target, await deps.port.read(target.qrId));
}

async function settle(deps: PaymentDeps, target: PaymentTarget, doc: QrDoc): Promise<PaymentOutcome> {
  const { pending, known } = target;
  const state = stateOf(doc, pending?.accountTitle);
  if (pending) {
    const own = samePayment(state, pending, deps.timezone);
    // Запрос ещё может дойти: рано решать, что отметки нет.
    if (!own && deps.now() - pending.at < PENDING_MS) return { state: "checking", paid: known };
    await deps.finish(state, pending.id, own);
  } else if (!samePayment(state, known, deps.timezone)) {
    await deps.finish(state, null, false);
  }
  return { state: "done", paid: state };
}

/** Отметить оплаченной (`wanted.paid`) или снять отметку. */
export async function markSupplyPayment(
  deps: PaymentDeps,
  target: PaymentTarget,
  wanted: SupplyPaid,
): Promise<PaymentOutcome> {
  const { timezone } = deps;
  let doc: QrDoc;
  try {
    doc = await deps.port.read(target.qrId);
  } catch (error) {
    throw new Error(qrErrorText(error));
  }
  if (doc.deleted) throw new Error("Накладной больше нет в Quick Resto. Обновите список");
  if ((await settle(deps, target, doc)).state === "checking") throw new Error(STILL_CHECKING);
  if (doc.processed !== true) throw new Error("Накладная не проведена в Quick Resto. Обновите список");
  const current = stateOf(doc);
  if (samePayment(current, wanted, timezone)) return { state: "done", paid: current };
  // Чужую отметку не перезаписываем: по ней уже мог появиться расход.
  if (wanted.paid && current.paid)
    throw new Error(`Накладную уже отметили оплаченной в Quick Resto: ${paidText(current, timezone) || "без даты и счёта"}`);

  const intent = await deps.begin(wanted);
  let answered = true;
  try {
    await deps.port.setPayment(doc, wanted.paid ? { paidAt: wanted.paidAt!, accountId: wanted.accountId! } : null);
  } catch (error) {
    if (!isAmbiguousQrError(error)) {
      await deps.finish(current, intent, false);
      throw new Error(qrErrorText(error));
    }
    answered = false;
  }
  let after: QrDoc;
  try {
    after = await readUntil(
      () => deps.port.read(target.qrId),
      (d) => samePayment(paymentOf(d), wanted, timezone),
      { ...WAIT, sleep: deps.sleep ?? realSleep },
    );
  } catch {
    return { state: "checking", paid: target.known };
  }
  const state = stateOf(after, wanted.accountTitle);
  if (samePayment(state, wanted, timezone)) {
    await deps.finish(state, intent, true);
    return { state: "done", paid: state };
  }
  if (!answered) return { state: "checking", paid: target.known };
  await deps.finish(state, intent, false);
  throw new Error(
    samePayment(state, current, timezone)
      ? "Quick Resto не записал отметку. Попробуйте ещё раз"
      : `Quick Resto записал не то, что выбрали: ${state.paid ? paidText(state, timezone) : "не оплачена"}. Проверьте отметку`,
  );
}
