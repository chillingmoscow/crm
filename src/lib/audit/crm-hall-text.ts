// Фразы журнала «Зала»: брони (`crm.reservation.*`, пишет команда броней, миграция 432)
// и справочник столов (`crm.venue_table.*`, действия вкладки «Столы» карточки заведения).
// Чистый модуль без JSX: его гоняет node --test, разметку добавляет crm-hall.tsx.
// Автор действия выводится лентой перед фразой; «(а)» согласует с полом автора gender.ts.

/** Все коды, которые пишут команда броней и действия со столами. */
export const CRM_RESERVATION_VERBS = [
  "created",
  "updated",
  "seated",
  "moved",
  "extended",
  "finished",
  "cancelled",
  "no_show",
  "reverted",
  // Пропуск на парковку (`crm_reservation_pass`, миграция 445).
  "pass_ordered",
  "pass_cleared",
  // Удаление резерва (`crm_reservation_delete`, миграции 484 и 497).
  "deleted",
  // Забытый резерв по кассе и исправление человеком (миграция 504).
  "cash_came",
  "cash_absent",
  "corrected",
] as const;
export const CRM_VENUE_TABLE_VERBS = [
  "created",
  "updated",
  "archived",
  "restored",
  "deleted",
  "reordered",
] as const;
/** Залы заведения (вкладка «Столы» карточки заведения и схема зала). */
export const CRM_VENUE_HALL_VERBS = ["created", "renamed", "deleted", "layout_updated"] as const;
export const CRM_HALL_AUDIT_CODES: string[] = [
  ...CRM_RESERVATION_VERBS.map((v) => `crm.reservation.${v}`),
  ...CRM_VENUE_TABLE_VERBS.map((v) => `crm.venue_table.${v}`),
  ...CRM_VENUE_HALL_VERBS.map((v) => `crm.venue_hall.${v}`),
];

/** Поля брони, которые правят «Изменить» и «дополнить», — по-русски для строки журнала. */
const RESERVATION_FIELDS: Record<string, string> = {
  wishes: "пожелания",
  wants: "пожелания к столу",
  channel: "откуда резерв",
  cars: "машины",
  hookah: "кальян к приходу",
  rules_ack: "правила заведения",
  event_terms: "условия мероприятия",
};
/** Поля стола в справочнике. */
const TABLE_FIELDS: Record<string, string> = {
  hall_id: "зал",
  code: "номер",
  name: "название",
  min_guests: "вместимость",
  comfort_guests: "вместимость",
  max_guests: "вместимость",
  seating_note: "подсказка при рассадке",
  description: "описание",
  quickresto_table_id: "стол в Quick Resto",
  console: "приставка",
  is_vip: "VIP-комната",
  vip_hour_price: "цена часа",
};
/** Подписи изменённых полей в порядке справочника (база сортирует поля по алфавиту). */
function fieldList(fields: string[], labels: Record<string, string>): string[] {
  return [...new Set(Object.keys(labels).filter((f) => fields.includes(f)).map((f) => labels[f]))];
}

type Details = Record<string, unknown>;

function str(d: Details, key: string): string {
  const v = d[key];
  return typeof v === "string" ? v : "";
}
function obj(v: unknown): Details {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Details) : {};
}
function codes(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/** «стол 4», «столы 4 и 5», «столы 1, 2 и 3». */
export function tablesText(list: string[]): string {
  if (list.length === 0) return "";
  if (list.length === 1) return `стол ${list[0]}`;
  return `столы ${list.slice(0, -1).join(", ")} и ${list.at(-1)}`;
}
/** Винительный после «за»/«на»: «за стол 4», «за столы 4 и 5». */
const za = (list: string[]) => (list.length ? `за ${tablesText(list)}` : "");
/** Родительный после «со»: «со стола 2», «со столов 2 и 3». */
function from(list: string[]): string {
  if (list.length === 0) return "";
  if (list.length === 1) return `со стола ${list[0]}`;
  return `со столов ${list.slice(0, -1).join(", ")} и ${list.at(-1)}`;
}

/** Творительный после «за»: «за столом 4», «за столами 4 и 5». */
function zaSat(list: string[]): string {
  if (list.length === 0) return "";
  if (list.length === 1) return `за столом ${list[0]}`;
  return `за столами ${list.slice(0, -1).join(", ")} и ${list.at(-1)}`;
}

/** «29.11» из `2026-11-29`. */
export function dayMonth(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return m ? `${m[3]}.${m[2]}` : value;
}

const MONTHS_GEN = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
/** «1 декабря» из `2026-12-01`. */
export function dayMonthLong(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return m ? `${Number(m[3])} ${MONTHS_GEN[Number(m[2]) - 1]}` : value;
}

export function rub(value: unknown): string {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(n)) return "";
  return `${new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(n)} ₽`;
}

/** Депозит брони после команды: итог («без депозита» при нуле), расчёт и причина
 *  ручной суммы. `removed` — бронь ушла с VIP-столов, депозит больше не считается. */
type Deposit = { amount: string; final: string; calculated: string; reason: string } | { removed: true };
function deposit(d: Details): Deposit | null {
  const after = obj(d.after);
  if (!("deposit" in after)) return null;
  // Снятым считается только депозит, который был: у новой брони без VIP-стола
  // в «after» лежит пустой депозит, а «before» нет.
  if (after.deposit === null) return obj(d.before).deposit ? { removed: true } : null;
  const dep = obj(after.deposit);
  if (!("final" in dep)) return null;
  const zero = Number(dep.final) === 0;
  return {
    amount: zero ? "без депозита" : rub(dep.final),
    final: zero ? "без депозита" : `депозит ${rub(dep.final)}`,
    calculated: rub(dep.calculated),
    reason: typeof dep.reason === "string" ? dep.reason : "",
  };
}

/** «Условия» мероприятия (миграция 482): что поменялось — строками «было → стало».
 *  Стрелка — только когда поле было записано раньше. */
function termsLines(d: Details): string[] {
  const after = obj(d.after);
  if (!("event_terms" in after)) return [];
  const b = obj(obj(d.before).event_terms), a = obj(after.event_terms);
  const money = (v: unknown) => (v == null ? "—" : rub(v) || "—");
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v : "—");
  const rows: [string, string, (v: unknown) => string][] = [
    ["deposit", "Депозит мероприятия", money],
    ["prepayment", "Предоплата", money],
    ["note", "Комментарий к условиям", text],
  ];
  return rows.flatMap(([key, label, fmt]) => {
    if (!(key in a) || (key in b && b[key] === a[key])) return [];
    return [`${label}: ${key in b ? `${fmt(b[key])} → ` : ""}${fmt(a[key])}`];
  });
}

function guestsWord(n: number): string {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return `${n} гость`;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return `${n} гостя`;
  return `${n} гостей`;
}

/** «на 29.11, 20:00–23:00» — рабочая дата и часы брони по поясу заведения. */
function when(d: Details): string {
  const date = str(d, "date"), start = str(d, "start"), end = str(d, "end");
  const time = start && end ? `${start}–${end}` : start;
  return [date && dayMonth(date), time].filter(Boolean).join(", ");
}

export type ReservationPhrase = {
  /** «посадил(а) гостей за стол 4, опоздание 12 мин». Имя гостя лента ставит после. */
  text: string;
  /** Строки под фразой. */
  lines: string[];
};

/** Фраза события брони. */
export function reservationPhrase(code: string, d: Details): ReservationPhrase {
  const verb = code.split(".").at(-1) ?? "";
  const tables = codes(d.tables);
  const before = codes(d.tablesBefore);
  const seated = str(d, "state") === "seated";
  const lines: string[] = [];
  const reason = str(d, "reason");
  const dep = deposit(d);
  /** «Депозит 6 000 ₽», «Без депозита · расчёт 9 000 ₽ · Все места заняты». */
  const depLine = () => {
    if (!dep) return;
    if ("removed" in dep) return void lines.push("Депозит больше не считается: VIP-столов в резерве нет");
    const head = dep.final.charAt(0).toUpperCase() + dep.final.slice(1);
    lines.push(dep.reason ? `${head} · расчёт ${dep.calculated} · ${dep.reason}` : head);
  };

  switch (verb) {
    case "created": {
      const after = obj(d.after);
      const party = typeof after.party_size === "number" ? guestsWord(after.party_size) : "";
      lines.push([when(d), tablesText(tables), party].filter(Boolean).join(" · "));
      depLine();
      return { text: "создал(а) резерв", lines };
    }
    case "seated": {
      // 512: касса сажает и отмечает приход сама, пользователя у записи нет — без «посадил(а)».
      if (d.fromCash === true) {
        const who = d.walkIn === true ? "гости посажены" : "гости по резерву пришли";
        return { text: `${who} по кассе ${za(tables)}`.trim(), lines };
      }
      if (d.walkIn === true) {
        return { text: `посадил(а) гостей без резерва ${za(tables)}`.trim(), lines };
      }
      // Опоздание — только записанное (больше 15 минут и подтверждено хостес); хостес
      // выбрала «Пришли вовремя» там, где опоздание считалось бы, — так и пишем.
      const late = obj(d.after).late_min;
      const tail = typeof late === "number" && late > 0 ? `, опоздание ${late} мин` : d.onTime === true ? ", пришли вовремя" : "";
      return { text: `посадил(а) гостей ${za(tables)}`.trim() + tail, lines };
    }
    case "moved": {
      // 509: перенесли заказ на кассе — гости переехали за ним, пользователя нет.
      if (d.fromCash === true) {
        return { text: `гости пересажены по кассе ${[from(before), za(tables)].filter(Boolean).join(" ")}`.trim(), lines };
      }
      // 524: «Поменять столами» — у каждого из двух резервов своя запись, с соседом по обмену.
      if (d.swap === true) {
        const other = str(d, "swapGuest");
        if (tables.length) lines.push(`Стол: ${before.join(", ") || "—"} → ${tables.join(", ")}`);
        depLine();
        return { text: `поменял(а) столами ${seated ? "гостей" : "резерв"}${other ? ` с резервом «${other}»` : ""}`, lines };
      }
      const target = seated ? za(tables) : tables.length ? `на ${tablesText(tables)}` : "";
      const text = seated
        ? `пересадил(а) гостей ${[from(before), target].filter(Boolean).join(" ")}`
        : `перенёс(ла) резерв ${[from(before), target].filter(Boolean).join(" ")}`;
      depLine();
      return { text: text.trim(), lines };
    }
    case "extended": {
      const end = str(d, "end");
      const money = dep && !("removed" in dep) ? `, ${dep.final}` : "";
      if (dep && !("removed" in dep) && dep.reason) lines.push(`Расчёт ${dep.calculated} · ${dep.reason}`);
      return { text: `продлил(а) резерв${end ? ` до ${end}` : ""}${money}`, lines };
    }
    case "finished": {
      const what = tablesText(tables) || "стол";
      if (d.fromCash === true) {
        return { text: `${what} ${tables.length <= 1 ? "закрыт" : "закрыты"} по кассе: гости рассчитались`, lines };
      }
      // Конец рабочего дня: стол закрыла фоновая задача (миграция 453), время ухода — оценка.
      if (d.auto === true) {
        const left = str(d, "left");
        const date = str(d, "date");
        if (date) lines.push(`Рабочий день ${dayMonth(date)}`);
        const one = tables.length <= 1;
        return { text: `${what} ${one ? "закрыт" : "закрыты"} автоматически в конце дня${left ? `: ушли в ${left} (закрытие заведения)` : ""}`, lines };
      }
      // Стол прошлого рабочего дня закрыли задним числом — со временем ухода гостей.
      if (d.backdated === true) {
        const left = str(d, "left");
        const date = str(d, "date");
        if (date) lines.push(`Рабочий день ${dayMonth(date)}`);
        return { text: `закрыл(а) ${what} задним числом${left ? `: ушли в ${left}` : ""}`, lines };
      }
      return { text: `закрыл(а) ${what}`, lines };
    }
    case "pass_ordered":
    case "pass_cleared": {
      // Номеров машин в журнале нет: его читают и без права на подробности гостя.
      const line = [when(d), tablesText(tables)].filter(Boolean).join(" · ");
      if (line) lines.push(line);
      return { text: verb === "pass_ordered" ? "заказал(а) пропуск на парковку" : "снял(а) отметку о пропуске на парковку", lines };
    }
    case "deleted": {
      // Резерва больше нет — что именно удалили, только из журнала: гость, день, часы, столы.
      const date = str(d, "date"), start = str(d, "start"), end = str(d, "end");
      const day = [date && dayMonthLong(date), start && end ? `${start}–${end}` : start].filter(Boolean).join(", ");
      const line = [str(d, "guest"), day, tablesText(tables)].filter(Boolean).join(" · ");
      if (line) lines.push(line);
      if (reason) lines.push(`Причина: ${reason}`);
      const notes = typeof d.notes === "number" ? d.notes : 0;
      if (notes > 0) lines.push(`Удалены заметки к резерву: ${notes}`);
      if (d.guestDeleted === true) lines.push("Удалён и гость — его создал этот резерв");
      return { text: d.fromCash === true ? "посадка удалена по кассе" : "удалил(а) резерв", lines };
    }
    case "cash_came":
    case "cash_absent":
    case "corrected": {
      const date = str(d, "date");
      if (date) lines.push(`Рабочий день ${dayMonth(date)}`);
      const came = verb === "cash_came" || d.came === true;
      const arrived = str(d, "arrived"), left = str(d, "left");
      if (came) {
        const t = tablesText(tables);
        const visit = [t && t.charAt(0).toUpperCase() + t.slice(1), arrived && left ? `с ${arrived} до ${left}` : ""].filter(Boolean).join(", ");
        if (visit) lines.push(visit);
      }
      if (verb === "cash_came") return { text: "резерв закрыт по кассе: гости пришли", lines };
      if (verb === "cash_absent") return { text: "резерв закрыт по кассе: гости не пришли (в неявки гостя не идёт)", lines };
      return { text: came ? "исправил(а): гости приходили" : "исправил(а): гости не приходили", lines };
    }
    case "cancelled":
      if (reason) lines.push(`Причина: ${reason}`);
      return { text: "отменил(а) резерв", lines };
    case "no_show":
      if (reason) lines.push(`Причина: ${reason}`);
      return { text: "отметил(а) неявку по резерву", lines };
    case "reverted": {
      const what = str(d, "reverted");
      // 524: «Ещё не пришли» — «Пришли» нажали по ошибке, резерв снова ждёт.
      if (d.notArrived === true) {
        const arrived = str(d, "arrived");
        if (arrived) lines.push(`Отметка прихода в ${arrived} стёрта`);
        return { text: "отметил(а), что гости ещё не пришли: резерв снова ждёт", lines };
      }
      if (d.otherGuests === true) {
        return { text: `отметил(а), что ${zaSat(tables) || "за столом"} другие гости: резерв снова ждёт`, lines };
      }
      if (d.fromCash === true) {
        // Касса закрыла стол, а чек вернулся — гости всё ещё за столом.
        if (what === "finish") return { text: `гости снова ${zaSat(tables) || "за столом"}: чек на кассе не закрыт`, lines };
        return { text: "приход по кассе отменён: заказ удалён сразу после открытия", lines };
      }
      const text =
        what === "seat"
          ? "отменил(а) посадку по резерву"
          : what === "finish"
            ? `вернул(а) гостей ${za(tables)}`.trim()
            : what === "walk_in"
              ? "отменил(а) посадку без резерва"
              : what === "cancel"
                ? "вернул(а) отменённый резерв"
                : what === "no_show"
                  ? "снял(а) отметку о неявке по резерву"
                  : "отменил(а) только что созданный резерв";
      return { text, lines };
    }
    case "updated": {
      const action = str(d, "action");
      // 446: машины, день, время или гость сменились — отметка «Пропуск заказан» снята.
      if (codes(d.fields).includes("pass_ordered_at") && obj(d.after).pass_ordered_at == null) {
        lines.push("Отметка «Пропуск заказан» снята — пропуск нужно заказать заново");
      }
      if (action === "deposit") {
        if (!dep || "removed" in dep) return { text: "изменил(а) депозит резерва", lines };
        lines.push(`Расчёт ${dep.calculated}${dep.reason ? ` · ${dep.reason}` : ""}`);
        return { text: `изменил(а) депозит резерва: ${dep.amount}`, lines };
      }
      if (action === "merge") {
        const from = str(d, "mergedStart");
        if (from) lines.push(`Вошла посадка с ${from}`);
        return { text: `объединил(а) две записи гостей ${zaSat(tables)}`.trim(), lines };
      }
      if (action === "companions") {
        const added = codes(d.added), removed = codes(d.removed);
        if (added.length) lines.push(`Добавили: ${added.join(", ")}`);
        if (removed.length) lines.push(`Убрали: ${removed.join(", ")}`);
        const where = zaSat(tables);
        // 515: гостей записала касса — пользователя у записи нет.
        if (d.fromCash === true) return { text: `гости записаны по кассе ${where}`.trim(), lines };
        return { text: where ? `записал(а), кто ещё ${where}` : "изменил(а) список гостей резерва", lines };
      }
      if (action === "terms") {
        lines.push(...termsLines(d));
        return { text: "изменил(а) условия мероприятия", lines };
      }
      if (action === "details") {
        const parts = [
          ...fieldList(codes(d.fields), RESERVATION_FIELDS),
          ...(d.guestPhone === true ? ["телефон гостя"] : []),
        ];
        if (parts.length) lines.push(`Записано: ${parts.join(", ")}`);
        return { text: "дополнил(а) резерв", lines };
      }
      const was = obj(d.was);
      if (str(was, "start")) {
        const wasWhen = when(was);
        lines.push(`Время: ${wasWhen} → ${when(d)}`);
      }
      if (Array.isArray(d.tablesBefore)) lines.push(`Стол: ${before.join(", ") || "—"} → ${tables.join(", ") || "—"}`);
      const b = obj(d.before), a = obj(d.after);
      if (typeof a.party_size === "number")
        lines.push(`Гостей: ${typeof b.party_size === "number" ? `${b.party_size} → ` : ""}${a.party_size}`);
      if ("guest_id" in a) lines.push("Сменили гостя");
      if ("confirmed" in a) lines.push(a.confirmed ? "Бронь подтверждена" : "Бронь не подтверждена");
      const other = fieldList(codes(d.fields), RESERVATION_FIELDS);
      if (other.length) lines.push(`Изменено: ${other.join(", ")}`);
      depLine();
      return { text: "изменил(а) резерв", lines };
    }
    default:
      return { text: "изменил(а) резерв", lines };
  }
}

/** Фраза события справочника столов: «добавил(а) стол 4 «Диван у бара»». */
export function venueTablePhrase(code: string, d: Details): { text: string; lines: string[] } {
  const verb = code.split(".").at(-1) ?? "";
  const label = [str(d, "code") && `стол ${str(d, "code")}`, str(d, "name") && `«${str(d, "name")}»`]
    .filter(Boolean)
    .join(" ") || "стол";
  switch (verb) {
    case "created":
      return { text: `добавил(а) ${label}`, lines: [] };
    case "updated": {
      if ("closedOn" in d) {
        return d.closedOn
          ? {
              text: `закрыл(а) на сегодня ${label}`,
              lines: [`Не используется ${dayMonth(String(d.closedOn))}`, ...(str(d, "reason") ? [`Причина: ${str(d, "reason")}`] : [])],
            }
          : { text: `снова открыл(а) ${label}`, lines: [] };
      }
      const changed = fieldList(codes(d.fields), TABLE_FIELDS);
      const lines = changed.length ? [`Изменено: ${changed.join(", ")}`] : [];
      if (str(d, "codeBefore")) lines.push(`Номер: ${str(d, "codeBefore")} → ${str(d, "code")}`);
      return { text: `изменил(а) ${label}`, lines };
    }
    case "archived":
      return { text: `переместил(а) в архив ${label}`, lines: [] };
    case "restored":
      return { text: `восстановил(а) ${label}`, lines: [] };
    case "deleted":
      return { text: `удалил(а) ${label}`, lines: [] };
    case "reordered": {
      // hallId пуст, когда переставленные столы оказались в разных залах.
      const n = typeof d.count === "number" ? d.count : null;
      const oneHall = typeof d.hallId === "string" && d.hallId !== "";
      return {
        text: `изменил(а) порядок столов ${oneHall ? "в зале" : "в залах"}`,
        lines: n ? [`${oneHall ? "Столов в зале" : "Столов"}: ${n}`] : [],
      };
    }
    default:
      return { text: `изменил(а) ${label}`, lines: [] };
  }
}

/** Фраза события зала: «добавил(а) зал «Веранда»», «переименовал(а) зал «Зал 1» в «Основной»». */
export function venueHallPhrase(code: string, d: Details): { text: string; lines: string[] } {
  const verb = code.split(".").at(-1) ?? "";
  const name = str(d, "name");
  const hall = name ? `зал «${name}»` : "зал";
  switch (verb) {
    case "created":
      return { text: `добавил(а) ${hall}`, lines: [] };
    case "renamed":
      return { text: str(d, "from") ? `переименовал(а) зал «${str(d, "from")}» в «${name}»` : `переименовал(а) ${hall}`, lines: [] };
    case "deleted":
      return { text: `удалил(а) ${hall}`, lines: [] };
    case "layout_updated":
      return {
        text: `сохранил(а) схему: ${hall}`,
        lines: typeof d.objects === "number" ? [`Объектов на схеме: ${d.objects}`] : [],
      };
    default:
      return { text: `изменил(а) ${hall}`, lines: [] };
  }
}
