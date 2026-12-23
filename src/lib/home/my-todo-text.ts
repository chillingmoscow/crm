import { formatDayMonth } from "../format/date.ts";

/**
 * «Что нужно сделать» на главной: чего не хватает в профиле сотрудника и
 * медкнижка. Пункт пропадает сам, когда данные появились; задач в базе нет.
 */
export type MyTodo = {
  key: "avatar" | "birth_date" | "phone" | "telegram_id" | "medical" | "chats";
  title: string;
  detail: string;
  /** Где сотрудник закроет пункт сам; у медкнижки — нет, её вносит управляющий. */
  href: string | null;
  tone: "warning" | "danger";
};

export type MyProfileFields = {
  avatar_url: string | null;
  birth_date: string | null;
  phone: string | null;
  telegram_id: string | null;
};

const PROFILE: { key: Exclude<MyTodo["key"], "medical" | "chats">; field: keyof MyProfileFields; title: string; detail: string }[] = [
  { key: "avatar", field: "avatar_url", title: "Добавьте фото", detail: "Чтобы коллеги узнавали вас" },
  { key: "birth_date", field: "birth_date", title: "Укажите дату рождения", detail: "Чтобы вас поздравили" },
  { key: "phone", field: "phone", title: "Укажите телефон", detail: "Чтобы с вами могли связаться" },
  { key: "telegram_id", field: "telegram_id", title: "Укажите Telegram ID", detail: "Чтобы вас пригласили в рабочие чаты" },
];

export type MyMedical = {
  required: boolean;
  present: boolean;
  /** «Действует до», `ГГГГ-ММ-ДД`. */
  validUntil: string | null;
};

/** «10 декабря», для другого года — с годом. */
const dayText = (iso: string, today: string) => formatDayMonth(iso, new Date(`${today}T12:00:00Z`));

function medicalTodo(medical: MyMedical, today: string, soonUntil: string): MyTodo | null {
  if (!medical.required) return null;
  const item = (title: string, detail: string, tone: MyTodo["tone"]): MyTodo => ({ key: "medical", title, detail, href: null, tone });
  if (!medical.present) return item("Предоставьте медкнижку", "Передайте её управляющему", "danger");
  if (!medical.validUntil || medical.validUntil > soonUntil) return null;
  return medical.validUntil < today
    ? item("Медкнижка просрочена", "Принесите управляющему новую", "danger")
    : item(`Медкнижка действует до ${dayText(medical.validUntil, today)}`, "Обновите её заранее и передайте управляющему", "warning");
}

export function myTodos(
  profile: MyProfileFields,
  medical: MyMedical,
  today: string,
  soonUntil: string,
  /** Вход через Telegram настроен: ID не вписывают, а подключают кнопкой в профиле. */
  telegramLogin = false,
  /** Положенные чаты, в которых его точно нет; «не проверить» сюда не входит. */
  chatsToJoin = 0,
): MyTodo[] {
  const book = medicalTodo(medical, today, soonUntil);
  const fields = PROFILE.filter((p) => !profile[p.field]?.trim()).map<MyTodo>((p) => ({
    key: p.key,
    title: p.title,
    detail: p.key === "telegram_id" && telegramLogin ? "Подключите Telegram — вас пригласят в чаты" : p.detail,
    href: "/profile",
    tone: "warning",
  }));
  const chats: MyTodo[] = chatsToJoin > 0
    ? [{ key: "chats", title: "Вступите в чаты", detail: `Осталось ${chatsToJoin}`, href: "/profile/chats", tone: "warning" }]
    : [];
  return [...(book ? [book] : []), ...fields, ...chats];
}
