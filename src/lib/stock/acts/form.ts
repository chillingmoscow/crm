// Форма акта списания, приготовления и переработки на телефоне и станции: чистые правила без React —
// разбор количества, подсказка единицы, готовность к отправке, состав приготовления,
// статус в «Моих актах», размер сжатого фото и разбор черновика после обновления приложения.

import { round5 } from "./cooking.ts";
import { ruleFor, smallUnit, type ProcessingTemplateView } from "./processing.ts";
import { validDate, zonedParts } from "../../sales/time.ts";

export const MAX_QUANTITY = 10_000;
export const MAX_LINES = 50;
/** За раз переносят по 30–40 табаков: запас больше, чем у списания (в базе — столько же). */
export const maxLines = (kind: ActKind) => (kind === "processing" ? 100 : MAX_LINES);
export const MAX_PHOTOS = 20;
export const MAX_COMMENT = 1000;
/** Длинная сторона фото после сжатия на устройстве. */
export const PHOTO_MAX_SIDE = 1600;

export type ActFormProduct = {
  id: string;
  name: string;
  /** Вид в каталоге (`PRODUCT_KIND_LABEL`); null — строка сохранённого акта. */
  kind: string | null;
  unitName: string | null;
  groupName: string | null;
  photoUrl: string | null;
  /** Фото из каталога крупно — просмотр по нажатию. */
  photoFullUrl: string | null;
};
export type ActFormPhoto = { fileId: string; url: string };
export type ActFormLine = {
  /** Ключ строки в форме (не id позиции акта). */
  key: string;
  product: ActFormProduct | null;
  /** Как набрал человек: «0,35». */
  quantity: string;
};
export type ActKind = "writeoff" | "cooking" | "processing" | "supply";
/** Виды с общей формой; у накладной своя — поставщик, номер и деньги (`supply-form.ts`). */
export type SheetKind = Exclude<ActKind, "supply">;
const ACT_KIND_LABEL: Record<ActKind, string> = {
  writeoff: "Списание",
  cooking: "Приготовление",
  processing: "Переработка",
  supply: "Накладная",
};
/**
 * Права вида: оформлять свои акты и проводить акты всей команды. Те же пары — в базе,
 * `private.stock_act_permission` (537).
 */
export const ACT_PERMISSIONS: Record<ActKind, { create: string; post: string }> = {
  writeoff: { create: "stock.create_acts", post: "stock.post_acts" },
  cooking: { create: "stock.create_cooking", post: "stock.post_cooking" },
  processing: { create: "stock.create_processing", post: "stock.post_processing" },
  supply: { create: "stock.create_supplies", post: "stock.post_supplies" },
};
export const ACT_KINDS = Object.keys(ACT_PERMISSIONS) as ActKind[];
/** Раздел «Документы» каждого вида: названия и подписи. */
export const ACT_SECTION: Record<
  ActKind,
  { title: string; href: string; noAccess: string; queueEmpty: string; mineEmpty: string }
> = {
  writeoff: {
    title: "Акты списаний",
    href: "/documents/writeoffs",
    noAccess: "Нет доступа к актам списаний",
    queueEmpty: "Новые списания сотрудников появятся здесь",
    mineEmpty: "Здесь будут ваши списания за последние 30 дней",
  },
  cooking: {
    title: "Акты приготовлений",
    href: "/documents/cooking",
    noAccess: "Нет доступа к актам приготовлений",
    queueEmpty: "Новые приготовления сотрудников появятся здесь",
    mineEmpty: "Здесь будут ваши приготовления за последние 30 дней",
  },
  processing: {
    title: "Акты переработки",
    href: "/documents/processing",
    noAccess: "Нет доступа к актам переработки",
    queueEmpty: "Новые переработки сотрудников появятся здесь",
    mineEmpty: "Здесь будут ваши переработки за последние 30 дней",
  },
  supply: {
    title: "Приходные накладные",
    href: "/documents/supplies",
    noAccess: "Нет доступа к накладным",
    queueEmpty: "Новые накладные сотрудников появятся здесь",
    mineEmpty: "Здесь будут ваши накладные за последние 30 дней",
  },
};
export function isActKind(kind: unknown): kind is ActKind {
  return typeof kind === "string" && Object.hasOwn(ACT_KIND_LABEL, kind);
}
export function isSheetKind(kind: unknown): kind is SheetKind {
  return isActKind(kind) && kind !== "supply";
}
/** Вид акта из базы: подпись или «Акт», если вид незнакомый. */
export function actKindLabel(kind: string): string {
  return isActKind(kind) ? ACT_KIND_LABEL[kind] : "Акт";
}

export type ActForm = {
  /** Ключ запроса — на открытую форму, не на ввод. */
  requestKey: string;
  kind: SheetKind;
  /** Правка своего акта: id и ревизия, с которой открыли. */
  actId: string | null;
  revision: number | null;
  lines: ActFormLine[];
  /** Причина — одна на весь акт; только у списания. */
  reasonExternalId: number | null;
  /** Переработка: выбранный шаблон; null — первый из настроек. */
  templateId: string | null;
  /** Фото акта целиком: разбитое снимают вместе. */
  photos: ActFormPhoto[];
  /** Выбранные дата и время по поясу заведения; null — сейчас, а у правки — прежние. */
  when: ActWhen | null;
  /** Правка: дата акта, с которой открыли (ISO). */
  occurredAt: string | null;
  /** Правка: акт оформляли с телефона — фото и комментарий обязательны и теперь. */
  fromPhone: boolean;
  comment: string;
};
/** «2026-12-21» и «14:53» по поясу заведения. */
export type ActWhen = { date: string; time: string };
export type ActFormReason = { externalId: number; title: string; photoRequired: boolean };

/**
 * Настройки заведения для формы: причины, задан ли склад для актов и телефон ли это — с него
 * фото и комментарий обязательны (решает сервер: `isPhoneUserAgent`).
 */
export type ActFormSetup = {
  reasons: ActFormReason[];
  storeConfigured: boolean;
  fromPhone: boolean;
  /** Человек проводит акты: в форме есть «Сохранить и провести». */
  canPost: boolean;
  /** Шаблоны переработки заведения. */
  templates: ProcessingTemplateView[];
  /** Пояс заведения: в нём показываем и вводим дату акта. */
  timezone: string;
};

/**
 * Телефон ли это по строке браузера. Планшеты и компьютеры — нет: iPad представляется
 * компьютером, у планшетов на Android нет слова «Mobile».
 */
export function isPhoneUserAgent(ua: string | null | undefined): boolean {
  return !!ua && (/iPhone|iPod/.test(ua) || (/Android/.test(ua) && /Mobile/.test(ua)));
}

export const NOT_CONFIGURED_TEXT = "Списание пока не настроено — обратитесь к управляющему";
export const COOKING_NOT_CONFIGURED_TEXT = "Приготовление пока не настроено — обратитесь к управляющему";
export const TEMPLATE_GONE_TEXT = "Шаблон этого акта убрали из настроек — выберите другой";
export const PROCESSING_NOT_CONFIGURED_TEXT = "Переработка пока не настроена — обратитесь к управляющему";

/**
 * Вид акта в заведении не настроен: форма говорит об этом сразу, вместо позиций, — база всё
 * равно не примет акт. Списанию нужны склад для актов и хотя бы одна причина, приготовлению —
 * только склад (причины у него нет), переработке — шаблон.
 */
export function setupBlocker(setup: ActFormSetup, kind: SheetKind = "writeoff"): string | null {
  if (kind === "processing") return setup.templates.length > 0 ? null : PROCESSING_NOT_CONFIGURED_TEXT;
  if (kind === "cooking") return setup.storeConfigured ? null : COOKING_NOT_CONFIGURED_TEXT;
  return !setup.storeConfigured || setup.reasons.length === 0 ? NOT_CONFIGURED_TEXT : null;
}

/**
 * Шаблон формы: выбранный, а если его нет — первый. Правка — исключение: шаблон акта убрали из
 * настроек, и подставить другой молча значило бы сменить акту склады. Там выбирает человек.
 */
export function activeTemplate(form: ActForm, templates: readonly ProcessingTemplateView[]): ProcessingTemplateView | null {
  if (form.kind !== "processing") return null;
  return templates.find((t) => t.id === form.templateId) ?? (form.actId ? null : (templates[0] ?? null));
}

export function emptyLine(key: string): ActFormLine {
  return { key, product: null, quantity: "" };
}

/** Новая форма: позиций нет, открыт поиск. */
export function emptyForm(requestKey: string, kind: SheetKind = "writeoff"): ActForm {
  return {
    requestKey,
    kind,
    actId: null,
    revision: null,
    lines: [],
    reasonExternalId: null,
    templateId: null,
    photos: [],
    when: null,
    occurredAt: null,
    fromPhone: false,
    comment: "",
  };
}

const PIECE_UNITS = new Set(["шт", "штука", "штук", "пц", "порция"]);

/**
 * Позиция из поиска становится строкой формы. Штучной и порционной («пц») сразу ставим 1 — чаще всего так и есть,
 * а поле под курсором.
 */
export function addProduct(form: ActForm, product: ActFormProduct, key: string): ActForm {
  const unit = (product.unitName ?? "").trim().toLowerCase().replace(/\.$/, "");
  const line: ActFormLine = {
    ...emptyLine(key),
    product,
    quantity: PIECE_UNITS.has(unit) ? "1" : "",
  };
  return { ...form, lines: [...form.lines, line] };
}

/**
 * Количество из поля: запятая или точка, до трёх знаков после неё, больше нуля и не больше
 * 10 000. Иначе null.
 */
export function parseActQuantity(raw: string): number | null {
  const text = raw.replace(/[\s\u00a0]/g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,3})?$/.test(text) && !/^\.\d{1,3}$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0 || value > MAX_QUANTITY) return null;
  return value;
}

/**
 * Количество строки в единице каталога. Переработку вводят в граммах и миллилитрах целыми:
 * «200» — это 0,2 кг.
 */
export function lineQuantity(kind: SheetKind, line: ActFormLine): number | null {
  const small = kind === "processing" ? smallUnit(line.product?.unitName ?? null) : null;
  if (!small) return parseActQuantity(line.quantity);
  const text = line.quantity.replace(/[\s\u00a0]/g, "");
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text) / small.factor;
  return value > 0 && value <= MAX_QUANTITY ? value : null;
}

/** Количество для поля: «0,35», «2»; у переработки — в граммах: «200». */
export function quantityText(value: number, kind: SheetKind = "writeoff", unitName: string | null = null): string {
  const small = kind === "processing" ? smallUnit(unitName) : null;
  if (small) return String(Math.round(value * small.factor));
  return String(Math.round(value * 1000) / 1000).replace(".", ",");
}

/**
 * Подсказка для весовых и объёмных единиц под полем: пока пусто — пример «0,35 = 350 г»,
 * дальше — сам ввод в граммах («= 40 г»), чтобы не ошибиться нулём.
 */
export function quantityHint(unitName: string | null, raw = ""): string | null {
  const small = smallUnit(unitName)?.label;
  if (!small) return null;
  if (!raw.trim()) return `0,35 = 350 ${small}`;
  const value = parseActQuantity(raw);
  return value !== null && value < 1 ? `= ${Math.round(value * 1000)} ${small}` : null;
}

type SetupRules = Pick<ActFormSetup, "reasons" | "fromPhone"> & Partial<Pick<ActFormSetup, "templates">>;

/**
 * Списание с телефона: ответственный не видел, что случилось, поэтому нужны комментарий и фото.
 * С компьютера и со станции — по желанию. При правке важно, откуда акт оформили, а не откуда
 * правят. То же правило в базе (`stock_act_save`).
 */
export function commentRequired(form: ActForm, setup: SetupRules): boolean {
  return form.kind === "writeoff" && (form.actId ? form.fromPhone : setup.fromPhone);
}
/** Фото — ещё и только для причин, которые его требуют (настройки заведения). */
export function photoRequired(form: ActForm, setup: SetupRules): boolean {
  return (
    commentRequired(form, setup) &&
    !!setup.reasons.find((r) => r.externalId === form.reasonExternalId)?.photoRequired
  );
}

/** Дата и время акта для полей формы. */
export function actWhen(at: string | number | Date, timezone: string): ActWhen {
  const p = zonedParts(new Date(at), timezone);
  return { date: p.date, time: `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}` };
}
const WHEN_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Момент по дате и времени заведения, мс; null — дата или время не заполнены. */
export function whenToMs(when: ActWhen, timezone: string): number | null {
  if (!validDate(when.date) || !WHEN_TIME.test(when.time)) return null;
  const wall = Date.parse(`${when.date}T${when.time}:00Z`);
  let instant = wall;
  for (let i = 0; i < 3; i++) {
    const shown = actWhen(instant, timezone);
    instant += wall - Date.parse(`${shown.date}T${shown.time}:00Z`);
  }
  return instant;
}
/** Насколько давней датой можно оформить акт (в базе — год). */
export const MAX_BACKDATE_DAYS = 365;
const FUTURE_SLACK_MS = 5 * 60_000;
/** Что не так с выбранной датой; null — всё в порядке или дату не меняли. */
export function whenIssue(when: ActWhen | null, timezone: string, now: number): string | null {
  if (!when) return null;
  const at = whenToMs(when, timezone);
  if (at === null) return "Укажите дату и время";
  if (at > now + FUTURE_SLACK_MS) return "Дата акта ещё не наступила";
  if (at < now - MAX_BACKDATE_DAYS * 24 * 60 * 60_000) return "Дата акта — не раньше чем год назад";
  return null;
}

export const NO_TECH_CARD_TEXT = "У позиции нет техкарты в Quick Resto";
export const PREVIEW_PENDING_TEXT = "Считаем состав…";
export const PREVIEW_UNAVAILABLE_TEXT =
  "Состав не загрузился — Quick Resto посчитает его сам; проведёт ответственный после проверки";
/** Сколько ждать расчёта состава: дальше — «не загрузился», отправить можно. */
export const PREVIEW_TIMEOUT_MS = 20_000;
export const PREVIEW_TIMEOUT_TEXT = "Quick Resto не ответил вовремя";

/**
 * Почему строку приготовления нельзя отправить: нет техкарты, позиция не связана с Quick
 * Resto (нет её id в каталоге) или её нельзя приготовить (не полуфабрикат и не
 * блюдо, в архиве).
 */
export type CookingLineIssue = "noTechCard" | "notLinked" | "notCookable";
export const COOKING_ISSUE_TEXT: Record<CookingLineIssue, string> = {
  noTechCard: NO_TECH_CARD_TEXT,
  notLinked: "Позиция не связана с Quick Resto",
  notCookable: "Позицию нельзя приготовить",
};

/**
 * Почему нельзя отправить: текст у кнопки («Лимонад: укажите количество») или null.
 * Пустая строка без позиции в конце списка не мешает, если есть хотя бы одна заполненная.
 * Приготовление ждёт состава по текущему вводу (`preview`): строку с отказом (нет техкарты,
 * не связана с Quick Resto, нельзя приготовить) отправить нельзя, отказ расчёта целиком
 * («Нет доступа…») — тоже; а если Quick Resto состав не отдал — можно, его посчитает Quick Resto.
 */
export function submitBlocker(
  form: ActForm,
  setup: SetupRules,
  preview: CookingPreviewState | null = null,
): string | null {
  // По порядку полей формы (дату проверяет `whenIssue`): причина, позиции, фото, комментарий.
  if (form.kind === "writeoff" && !setup.reasons.some((r) => r.externalId === form.reasonExternalId))
    return "Выберите причину";
  const template = activeTemplate(form, setup.templates ?? []);
  if (form.kind === "processing" && !template)
    return form.actId && setup.templates?.length ? TEMPLATE_GONE_TEXT : PROCESSING_NOT_CONFIGURED_TEXT;
  const lines = meaningfulLines(form.lines);
  if (lines.length === 0) return "Добавьте позицию";
  if (form.comment.length > MAX_COMMENT) return "Комментарий — не длиннее 1000 символов";
  const numbered = (line: ActFormLine, text: string) =>
    lines.length === 1
      ? text
      : `${line.product?.name ?? "Позиция"}: ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
  for (const line of lines) {
    if (!line.product) return "Выберите позицию";
    if (lineQuantity(form.kind, line) === null) {
      const small = form.kind === "processing" && line.quantity.trim() ? smallUnit(line.product.unitName) : null;
      return numbered(line, small ? `Укажите ${small.label === "г" ? "граммы" : "миллилитры"} целым числом` : "Укажите количество");
    }
  }
  if (template) {
    const alien = lines.find((line) => !ruleFor(template.results, line.product?.name ?? ""));
    return alien ? numbered(alien, `Не подходит к шаблону «${template.name}»`) : null;
  }
  if (form.kind === "writeoff") {
    if (photoRequired(form, setup) && form.photos.length === 0) return "Приложите фото";
    return commentRequired(form, setup) && !form.comment.trim() ? "Напишите в комментарии, что случилось" : null;
  }
  const current = currentCookingPreview(form, preview);
  if (!current) return PREVIEW_PENDING_TEXT;
  if (current.kind === "refused") return current.reason;
  for (const line of lines) {
    const issue = cookingLineIssue(current, line.key);
    if (issue) return numbered(line, COOKING_ISSUE_TEXT[issue]);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Состав приготовления
// ---------------------------------------------------------------------------

export type CookingComponentView = {
  name: string;
  unitName: string | null;
  quantity: number;
  /** Остаток на складе сейчас; null — Quick Resto не отдал. */
  storeQuantity: number | null;
};
export type CookingLinePreview = { issue: CookingLineIssue | null; components: CookingComponentView[] };
/**
 * Посчитанный состав и ввод, для которого он посчитан (`sig`). Строки — по ключу строки
 * формы: ответ сервера идёт по порядку отправленных строк (одна позиция может стоять в
 * двух строках), ключи кладёт форма. `unavailable` — Quick Resto не ответил (отправить
 * можно, кроме строк с отказом, известным без Quick Resto, — `issues`), `refused` — расчёт
 * отклонён по вводу или правам (текст показывается, отправить нельзя).
 */
export type CookingPreviewState =
  | { kind: "ready"; sig: string; lines: Record<string, CookingLinePreview> }
  | { kind: "unavailable"; sig: string; reason: string; issues?: Record<string, CookingLineIssue> }
  | { kind: "refused"; sig: string; reason: string };

/**
 * Что отправить на расчёт состава: строки с позицией и верным количеством, в порядке формы.
 * `sig` меняется вместе с позицией или количеством любой из них; пустой — считать нечего.
 */
export function cookingPreviewRequest(form: ActForm): {
  sig: string;
  keys: string[];
  lines: Array<{ productId: string; quantity: number }>;
} {
  const keys: string[] = [];
  const lines: Array<{ productId: string; quantity: number }> = [];
  for (const l of form.lines) {
    const quantity = parseActQuantity(l.quantity);
    if (!l.product || quantity === null) continue;
    keys.push(l.key);
    lines.push({ productId: l.product.id, quantity });
  }
  return { sig: lines.length ? JSON.stringify([keys, lines]) : "", keys, lines };
}

/** Состав, посчитанный для нынешнего ввода, или null (ещё считается или ввод поменяли). */
export function currentCookingPreview(form: ActForm, preview: CookingPreviewState | null): CookingPreviewState | null {
  if (!preview) return null;
  const { sig } = cookingPreviewRequest(form);
  return sig && preview.sig === sig ? preview : null;
}

/**
 * Количество компонента с единицей. Вес и объём — в граммах и миллилитрах, как вводят в
 * переработке («1,67 мл», «2 799,75 г»), остальное — в своей единице. Округление — до 5 знаков
 * исходной единицы (как считает Quick Resto, `round5`): у кг и л это сотые доли грамма и
 * миллилитра, лишние нули отбрасываются. Положительное меньше точности — «< 0,01 г», не «0»;
 * отрицательное, которое округляется в ноль, — «0» (меньше точности Quick Resto — не нехватка).
 */
export function formatComponentQuantity(value: number | null | undefined, unitName: string | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const small = smallUnit(unitName ?? null);
  const unit = small?.label ?? unitName ?? "ед.";
  const digits = small ? 2 : 5;
  const scale = (n: number) => (small ? Math.round(n * small.factor * 100) / 100 : n);
  const format = (n: number) =>
    new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 0, maximumFractionDigits: digits }).format(n);
  const shown = scale(round5(value));
  if (shown === 0 && value > 0) return `< ${format(10 ** -digits)} ${unit}`;
  return `${format(shown === 0 ? 0 : shown)} ${unit}`;
}

/** Отказ строки по посчитанному составу (и когда Quick Resto не ответил, но отказ известен без него). */
export function cookingLineIssue(preview: CookingPreviewState, key: string): CookingLineIssue | null {
  if (preview.kind === "ready") return preview.lines[key]?.issue ?? null;
  if (preview.kind === "unavailable") return preview.issues?.[key] ?? null;
  return null;
}

/** Компонента на складе меньше, чем спишется (с точностью Quick Resto — 5 знаков). */
export function componentShort(c: CookingComponentView): boolean {
  return c.storeQuantity !== null && round5(c.storeQuantity - c.quantity) < 0;
}

/** Строки, которые уйдут в акт: брошенная пустая строка (без позиции и ввода) не считается. */
export function meaningfulLines(lines: readonly ActFormLine[]): ActFormLine[] {
  return lines.filter((l) => l.product || l.quantity.trim());
}

/** Строки для сохранения (форма уже проверена `submitBlocker`). */
export function toSaveLines(form: ActForm) {
  return meaningfulLines(form.lines).map((l) => ({
    productId: l.product!.id,
    quantity: lineQuantity(form.kind, l)!,
  }));
}

/** Есть ли в форме что терять (для «Очистить» и подтверждения). */
export function formHasInput(form: ActForm): boolean {
  return meaningfulLines(form.lines).length > 0 || form.reasonExternalId !== null || form.when !== null || form.photos.length > 0 || form.comment.trim() !== "";
}

// ---------------------------------------------------------------------------
// «Мои акты»
// ---------------------------------------------------------------------------

export type ActStatusTone = "neutral" | "info" | "success" | "warning" | "danger";
export type ActStatusView = { label: string; tone: ActStatusTone; editable: boolean; resend: boolean };

/**
 * Статус акта для автора. Удалённые в «Моих актах» не показываются (`null`). `inProgress` —
 * переработка, которая отправляется и проводится сама (`isActInProgress`): менять её рано.
 */
export function actStatusView(status: string, inProgress = false): ActStatusView | null {
  if (inProgress) return { label: "Проводится", tone: "info", editable: false, resend: false };
  switch (status) {
    case "pending":
      return { label: "Ждёт проведения", tone: "info", editable: true, resend: false };
    case "posting":
      return { label: "Проводится", tone: "info", editable: false, resend: false };
    case "posted":
      return { label: "Проведён", tone: "success", editable: false, resend: false };
    case "rejected":
      return { label: "Отклонён", tone: "warning", editable: false, resend: false };
    case "saved":
    case "send_failed":
    case "send_unknown":
      return { label: "Не отправлен в Quick Resto", tone: "warning", editable: true, resend: true };
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Фото
// ---------------------------------------------------------------------------

/** Размер после сжатия: длинная сторона не больше `max`, пропорции сохраняются, не увеличиваем. */
export function fitWithin(width: number, height: number, max = PHOTO_MAX_SIDE): { width: number; height: number } {
  if (!(width > 0) || !(height > 0)) return { width: 0, height: 0 };
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

// ---------------------------------------------------------------------------
// Черновик
// ---------------------------------------------------------------------------

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown, max = 500): string | null => (typeof v === "string" ? v.slice(0, max) : null);

function readProduct(v: unknown): ActFormProduct | null {
  if (!v || typeof v !== "object") return null;
  const p = v as Record<string, unknown>;
  if (typeof p.id !== "string" || !UUID.test(p.id) || typeof p.name !== "string") return null;
  return { id: p.id, name: p.name.slice(0, 500), kind: str(p.kind, 50), unitName: str(p.unitName, 50), groupName: str(p.groupName), photoUrl: str(p.photoUrl, 2000), photoFullUrl: str(p.photoFullUrl, 2000) };
}

export function readLine(v: unknown, key: string): ActFormLine | null {
  if (!v || typeof v !== "object") return null;
  const l = v as Record<string, unknown>;
  return {
    key: typeof l.key === "string" && l.key ? l.key.slice(0, 100) : key,
    product: readProduct(l.product),
    quantity: str(l.quantity, 20) ?? "",
  };
}

export const readPhotos = (v: unknown): ActFormPhoto[] =>
  Array.isArray(v)
    ? v
        .filter((p): p is ActFormPhoto => !!p && typeof p === "object" && typeof (p as ActFormPhoto).fileId === "string"
          && UUID.test((p as ActFormPhoto).fileId) && typeof (p as ActFormPhoto).url === "string")
        .map((p) => ({ fileId: p.fileId, url: p.url }))
    : [];
export function readWhen(v: unknown): ActWhen | null {
  const w = v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  return w && typeof w.date === "string" && typeof w.time === "string" ? { date: w.date.slice(0, 10), time: w.time.slice(0, 5) } : null;
}
const readReason = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null);

/**
 * Форма из черновика (sessionStorage после обновления или закрытия окна). Чужое или
 * испорченное — null: форма откроется пустой. Черновик до приготовления (без вида) —
 * списание; вид, которого форма не знает (например, из более новой версии), — null, а не
 * списание: иначе позиции чужого вида молча стали бы списанием.
 */
export function readFormDraft(raw: unknown): ActForm | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Record<string, unknown>;
  if (typeof d.requestKey !== "string" || !UUID.test(d.requestKey)) return null;
  const actId = typeof d.actId === "string" && UUID.test(d.actId) ? d.actId : null;
  const revision = typeof d.revision === "number" && Number.isSafeInteger(d.revision) && d.revision > 0 ? d.revision : null;
  if (actId && revision === null) return null;
  if (d.kind !== undefined && !isSheetKind(d.kind)) return null;
  const kind: SheetKind = isSheetKind(d.kind) ? d.kind : "writeoff";
  if (!Array.isArray(d.lines)) return null;
  // Строка без позиции — из прежней формы: в новой строка появляется вместе с позицией.
  const lines = d.lines
    .slice(0, maxLines(kind))
    .map((l, i) => readLine(l, `l${i}`))
    .filter((l): l is ActFormLine => l !== null && l.product !== null);
  // Черновик прежней формы: причина и фото лежали в строках. Причину берём, если она одна.
  const old = (d.reasonExternalId === undefined ? d.lines : []).filter((l): l is Record<string, unknown> => !!l && typeof l === "object");
  const oldReasons = new Set(old.map((l) => readReason(l.reasonExternalId)));
  const reason = readReason(d.reasonExternalId) ?? (oldReasons.size === 1 ? [...oldReasons][0] : null);
  const photos = [...readPhotos(d.photos), ...old.flatMap((l) => readPhotos(l.photos))];
  return {
    requestKey: d.requestKey,
    kind,
    actId,
    revision: actId ? revision : null,
    lines,
    reasonExternalId: kind === "writeoff" ? reason : null,
    templateId: kind === "processing" && typeof d.templateId === "string" && UUID.test(d.templateId) ? d.templateId : null,
    photos: photos.slice(0, MAX_PHOTOS),
    when: readWhen(d.when),
    occurredAt: actId && typeof d.occurredAt === "string" && Number.isFinite(Date.parse(d.occurredAt)) ? d.occurredAt : null,
    fromPhone: d.fromPhone === true,
    comment: str(d.comment, MAX_COMMENT) ?? "",
  };
}
