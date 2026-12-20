/**
 * Отметка о медкнижке в списке «Сотрудники» и напоминание по ней в рабочий чат.
 * Без server-only: считают и браузер, и сервер, и тесты node.
 */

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
  if (diffDays < 0) {
    return {
      kind: "expired",
      label: "Медкнижка просрочена",
      title: `Срок действия медкнижки истёк ${until}.`,
      until,
    };
  }
  if (diffDays <= 30) {
    return {
      kind: "soon",
      label: diffDays === 0 ? "Истекает сегодня" : `Истекает через ${diffDays} дн.`,
      title: `Срок действия медкнижки заканчивается ${until}.`,
      until,
    };
  }
  return null;
}

const escapeHtml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Суммы штрафов из настроек оплаты труда; null — такого штрафа нет. */
export type MedbookFines = { missing: number | null; expiry: number | null };

/**
 * Текст напоминания: `html` — боту, `text` — в окно подтверждения. С числовым
 * Telegram ID имя становится упоминанием, и человеку приходит уведомление.
 */
export function medbookReminder(
  status: Pick<MedbookStatus, "kind" | "until">,
  name: string,
  telegramId: string | null,
  fines: MedbookFines,
): { html: string; text: string } {
  const fine = status.kind === "missing" ? fines.missing : fines.expiry;
  const body = {
    missing: "тебе нужно принести медкнижку.",
    expired: `твоя медкнижка просрочена, срок истёк ${status.until}. Обнови её.`,
    soon: `твоя медкнижка действует до ${status.until}. Обнови её заранее.`,
  }[status.kind];
  const warning = fine
    ? ` ${status.kind === "missing" ? "За её отсутствие" : "За просроченную медкнижку"} штраф ${fine.toLocaleString("ru-RU")} ₽.`
    : "";
  const tail = `, напоминаем: ${body}${warning}`;
  const who =
    telegramId && /^\d+$/.test(telegramId)
      ? `<a href="tg://user?id=${telegramId}">${escapeHtml(name)}</a>`
      : `<b>${escapeHtml(name)}</b>`;
  return { html: `🩺 ${who}${tail}`, text: `🩺 ${name}${tail}` };
}
