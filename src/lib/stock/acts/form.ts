// Форма акта списания на телефоне и станции: чистые правила без React —
// разбор количества, подсказка единицы, готовность к отправке, статус в «Моих актах»,
// размер сжатого фото и разбор черновика после обновления приложения.

export const MAX_QUANTITY = 10_000;
export const MAX_LINES = 50;
export const MAX_PHOTOS_PER_LINE = 10;
export const MAX_COMMENT = 1000;
/** Длинная сторона фото после сжатия на устройстве. */
export const PHOTO_MAX_SIDE = 1600;

export type ActFormProduct = {
  id: string;
  name: string;
  unitName: string | null;
  groupName: string | null;
  photoUrl: string | null;
};
export type ActFormPhoto = { fileId: string; url: string };
export type ActFormLine = {
  /** Ключ строки в форме (не id позиции акта). */
  key: string;
  product: ActFormProduct | null;
  /** Как набрал человек: «0,35». */
  quantity: string;
  reasonExternalId: number | null;
  myFault: boolean;
  photos: ActFormPhoto[];
};
export type ActForm = {
  /** Ключ запроса — на открытую форму, не на ввод. */
  requestKey: string;
  /** Правка своего акта: id и ревизия, с которой открыли. */
  actId: string | null;
  revision: number | null;
  lines: ActFormLine[];
  comment: string;
};
export type ActFormReason = { externalId: number; title: string; photoRequired: boolean };

/** Настройки заведения для формы: причины и задан ли склад для актов. */
export type ActFormSetup = { reasons: ActFormReason[]; storeConfigured: boolean };

export const NOT_CONFIGURED_TEXT = "Списание пока не настроено — обратитесь к управляющему";

/**
 * Списание в заведении не настроено (нет склада для актов или ни одной причины): форма
 * говорит об этом сразу, вместо позиций, — база всё равно не примет акт.
 */
export function setupBlocker(setup: ActFormSetup): string | null {
  return !setup.storeConfigured || setup.reasons.length === 0 ? NOT_CONFIGURED_TEXT : null;
}

export function emptyLine(key: string): ActFormLine {
  return { key, product: null, quantity: "", reasonExternalId: null, myFault: false, photos: [] };
}

export function emptyForm(requestKey: string, lineKey: string): ActForm {
  return { requestKey, actId: null, revision: null, lines: [emptyLine(lineKey)], comment: "" };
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

/** Количество для поля: «0,35», «2». */
export function quantityText(value: number): string {
  return String(Math.round(value * 1000) / 1000).replace(".", ",");
}

/** Подсказка для весовых и объёмных единиц: «0,35 = 350 г». */
export function quantityHint(unitName: string | null): string | null {
  const unit = (unitName ?? "").trim().toLowerCase().replace(/\.$/, "");
  if (unit === "кг" || unit === "килограмм") return "0,35 = 350 г";
  if (unit === "л" || unit === "литр") return "0,35 = 350 мл";
  return null;
}

export type LineIssue = "product" | "quantity" | "reason" | "photo";

/** Чего не хватает строке, чтобы отправить; первое по порядку полей. */
export function lineIssue(line: ActFormLine, reasons: readonly ActFormReason[]): LineIssue | null {
  if (!line.product) return "product";
  if (parseActQuantity(line.quantity) === null) return "quantity";
  const reason = reasons.find((r) => r.externalId === line.reasonExternalId);
  if (!reason) return "reason";
  if (reason.photoRequired && line.photos.length === 0) return "photo";
  return null;
}

const ISSUE_TEXT: Record<LineIssue, string> = {
  product: "Выберите позицию",
  quantity: "Укажите количество",
  reason: "Выберите причину",
  photo: "Приложите фото",
};

/**
 * Почему нельзя отправить: текст под кнопкой («Позиция 2: приложите фото») или null.
 * Пустая строка без позиции в конце списка не мешает, если есть хотя бы одна заполненная.
 */
export function submitBlocker(form: ActForm, reasons: readonly ActFormReason[]): string | null {
  const lines = meaningfulLines(form.lines);
  if (lines.length === 0) return "Добавьте позицию";
  if (form.comment.length > MAX_COMMENT) return "Комментарий — не длиннее 1000 символов";
  for (const line of lines) {
    const issue = lineIssue(line, reasons);
    if (issue) {
      const text = ISSUE_TEXT[issue];
      if (lines.length === 1) return text;
      const n = form.lines.indexOf(line) + 1;
      return `Позиция ${n}: ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
    }
  }
  return null;
}

/** Строки, которые уйдут в акт: брошенная пустая строка (без позиции и ввода) не считается. */
export function meaningfulLines(lines: readonly ActFormLine[]): ActFormLine[] {
  return lines.filter((l) => l.product || l.quantity.trim() || l.reasonExternalId !== null || l.photos.length > 0);
}

/** Строки для сохранения (форма уже проверена `submitBlocker`). */
export function toSaveLines(form: ActForm) {
  return meaningfulLines(form.lines).map((l) => ({
    productId: l.product!.id,
    quantity: parseActQuantity(l.quantity)!,
    reasonExternalId: l.reasonExternalId,
    myFault: l.myFault,
    photoFileIds: l.photos.map((p) => p.fileId),
  }));
}

/** Есть ли в форме что терять (для «Очистить» и подтверждения). */
export function formHasInput(form: ActForm): boolean {
  return meaningfulLines(form.lines).length > 0 || form.comment.trim() !== "";
}

// ---------------------------------------------------------------------------
// «Мои акты»
// ---------------------------------------------------------------------------

export type ActStatusTone = "neutral" | "info" | "success" | "warning" | "danger";
export type ActStatusView = { label: string; tone: ActStatusTone; editable: boolean; resend: boolean };

/** Статус акта для автора. Удалённые в «Моих актах» не показываются (`null`). */
export function actStatusView(status: string): ActStatusView | null {
  switch (status) {
    case "pending":
      return { label: "Ждёт проведения", tone: "info", editable: true, resend: false };
    case "posting":
      return { label: "Проводится", tone: "info", editable: false, resend: false };
    case "posted":
      return { label: "Проведён", tone: "success", editable: false, resend: false };
    case "rejected":
      return { label: "Отклонён", tone: "danger", editable: false, resend: false };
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown, max = 500): string | null => (typeof v === "string" ? v.slice(0, max) : null);

function readProduct(v: unknown): ActFormProduct | null {
  if (!v || typeof v !== "object") return null;
  const p = v as Record<string, unknown>;
  if (typeof p.id !== "string" || !UUID.test(p.id) || typeof p.name !== "string") return null;
  return { id: p.id, name: p.name.slice(0, 500), unitName: str(p.unitName, 50), groupName: str(p.groupName), photoUrl: str(p.photoUrl, 2000) };
}

function readLine(v: unknown, key: string): ActFormLine | null {
  if (!v || typeof v !== "object") return null;
  const l = v as Record<string, unknown>;
  const reason = typeof l.reasonExternalId === "number" && Number.isSafeInteger(l.reasonExternalId) && l.reasonExternalId > 0
    ? l.reasonExternalId
    : null;
  const photos = Array.isArray(l.photos)
    ? l.photos
        .filter((p): p is ActFormPhoto => !!p && typeof p === "object" && typeof (p as ActFormPhoto).fileId === "string"
          && UUID.test((p as ActFormPhoto).fileId) && typeof (p as ActFormPhoto).url === "string")
        .slice(0, MAX_PHOTOS_PER_LINE)
        .map((p) => ({ fileId: p.fileId, url: p.url }))
    : [];
  return {
    key: typeof l.key === "string" && l.key ? l.key.slice(0, 100) : key,
    product: readProduct(l.product),
    quantity: str(l.quantity, 20) ?? "",
    reasonExternalId: reason,
    myFault: l.myFault === true,
    photos,
  };
}

/**
 * Форма из черновика (sessionStorage после обновления или закрытия окна). Чужое или
 * испорченное — null: форма откроется пустой.
 */
export function readFormDraft(raw: unknown): ActForm | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Record<string, unknown>;
  if (typeof d.requestKey !== "string" || !UUID.test(d.requestKey)) return null;
  const actId = typeof d.actId === "string" && UUID.test(d.actId) ? d.actId : null;
  const revision = typeof d.revision === "number" && Number.isSafeInteger(d.revision) && d.revision > 0 ? d.revision : null;
  if (actId && revision === null) return null;
  const lines = Array.isArray(d.lines)
    ? d.lines.slice(0, MAX_LINES).map((l, i) => readLine(l, `l${i}`)).filter((l): l is ActFormLine => l !== null)
    : [];
  if (lines.length === 0) return null;
  return { requestKey: d.requestKey, actId, revision: actId ? revision : null, lines, comment: str(d.comment, MAX_COMMENT) ?? "" };
}
