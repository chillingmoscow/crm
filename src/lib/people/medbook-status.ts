/**
 * Отметка о медкнижке в списке «Сотрудники» и напоминание по ней в рабочий чат.
 * Без server-only: считают и браузер, и сервер, и тесты node.
 */

import { formatDateCell } from "../format/date.ts";

export type MedbookStatus = {
  kind: "expired" | "soon" | "missing";
  label: string;
  title: string;
  /** «01.12.2026»; null, когда медкнижки нет. */
  until: string | null;
};

/** Состояние из зарплатной карточки (блок «Медкнижка»). */
type CardStatus = {
  required: boolean | null;
  state: "missing" | "present";
  validUntil: string | null;
};

/**
 * null — медкнижка не требуется, не заполнена у сотрудника без зарплатной
 * карточки или срок > 30 дней.
 *
 * У сотрудника с зарплатной карточкой источник — блок «Медкнижка» карточки
 * (`status`): «Нет» тоже видно в списке. Без неё — срок «Действует до» из
 * профиля.
 *
 * Дата сравнивается по календарному дню заведения (без UTC-сдвига), чтобы
 * «истекает сегодня» считалось одинаково в Москве и Калининграде.
 */
export function medbookStatus(
  medicalBookDate: string | null,
  /** Сегодня в поясе заведения, «2026-11-27». */
  todayIso: string,
  status?: CardStatus,
): MedbookStatus | null {
  if (status) {
    if (status.required === false) return null;
    if (status.state === "missing")
      return {
        kind: "missing",
        label: "Нет медкнижки",
        title:
          "Медкнижки нет. Когда сотрудник принесёт её, отметьте «Есть» и даты в карточке → «Документы».",
        until: null,
      };
    medicalBookDate = status.validUntil;
  }
  if (!medicalBookDate) return null;
  const today = new Date(todayIso + "T00:00:00");
  const expiry = new Date(medicalBookDate + "T00:00:00");
  if (Number.isNaN(expiry.getTime())) return null;
  const diffDays = Math.round((expiry.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
  const until = expiry.toLocaleDateString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  // В подсказке — как в списках: «16 ноя»; полная дата идёт в сообщение чата.
  const day = formatDateCell(medicalBookDate, undefined, { now: today });
  if (diffDays < 0) {
    return {
      kind: "expired",
      label: "Медкнижка просрочена",
      title: `Срок действия медкнижки истёк ${day}.`,
      until,
    };
  }
  if (diffDays <= 30) {
    return {
      kind: "soon",
      label: diffDays === 0 ? "Истекает сегодня" : `Истекает через ${diffDays} дн.`,
      title: `Срок действия медкнижки заканчивается ${day}.`,
      until,
    };
  }
  return null;
}

const escapeHtml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Какие штрафы за медкнижку включены в настройках оплаты труда. */
export type MedbookFines = { missing: boolean; expiry: boolean };

/** Кусок строки сообщения: окно в приложении рисует их так же, как чат. */
export type MedbookPart = { text: string; bold?: boolean; mention?: string };

const partHtml = ({ text, bold, mention }: MedbookPart) => {
  if (mention) return `<a href="tg://user?id=${mention}">${escapeHtml(text)}</a>`;
  return bold ? `<b>${escapeHtml(text)}</b>` : escapeHtml(text);
};

/**
 * Напоминание: `html` — боту, `lines` — в окно подтверждения (пустая строка —
 * отступ между абзацами). С числовым Telegram ID имя становится упоминанием,
 * и человеку приходит уведомление.
 */
export function medbookReminder(
  status: Pick<MedbookStatus, "kind" | "until">,
  name: string,
  telegramId: string | null,
  fines: MedbookFines,
): { html: string; lines: MedbookPart[][] } {
  const until = { text: status.until ?? "", bold: true };
  const { icon, title, body } = {
    missing: {
      icon: "🩺",
      title: "Нет медкнижки",
      body: [{ text: ", тебе нужно принести медкнижку." }],
    },
    expired: {
      icon: "🚨",
      title: "Медкнижка просрочена",
      body: [{ text: ", срок твоей медкнижки истёк " }, until, { text: ". Обнови её." }],
    },
    soon: {
      icon: "⏳",
      title: "Медкнижка скоро закончится",
      body: [{ text: ", твоя медкнижка действует до " }, until, { text: ". Обнови её заранее." }],
    },
  }[status.kind];
  const who: MedbookPart =
    telegramId && /^\d+$/.test(telegramId)
      ? { text: name, mention: telegramId }
      : { text: name, bold: true };
  const lines: MedbookPart[][] = [
    [{ text: `${icon} ` }, { text: title, bold: true }],
    [],
    [who, ...body],
  ];
  if (status.kind === "missing" ? fines.missing : fines.expiry)
    lines.push([], [
      {
        text: `⚠️ ${status.kind === "missing" ? "За её отсутствие" : "За просроченную медкнижку"} `,
      },
      { text: "полагается штраф", bold: true },
      { text: "." },
    ]);
  return { html: lines.map((line) => line.map(partHtml).join("")).join("\n"), lines };
}
