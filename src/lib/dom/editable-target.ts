/**
 * Нажатие клавиши пришло в поле ввода (или внутрь него) — глобальные клавиши
 * его не трогают: цифры ПИНа на станции, горячие клавиши «Резервов».
 *
 * Поле — `input`, `textarea`, `select`, редактируемый текст (`contenteditable`,
 * кроме `"false"`) и комбобокс/поле поиска по роли (`combobox`, `textbox`,
 * `searchbox`) — сам элемент или любой его предок. Без DOM-зависимостей:
 * узел описан минимально (`NodeLike`), чтобы логику гонял `node --test`.
 */

export type NodeLike = {
  tagName?: string;
  getAttribute?: (name: string) => string | null;
  parentElement?: NodeLike | null;
};

const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
const EDITABLE_ROLES = new Set(["combobox", "textbox", "searchbox"]);

function editableSelf(node: NodeLike): boolean {
  if (node.tagName && EDITABLE_TAGS.has(node.tagName.toUpperCase())) return true;
  const ce = node.getAttribute?.("contenteditable");
  // `contenteditable` без значения ("") и "true" / "plaintext-only" — редактируемое.
  if (ce !== null && ce !== undefined && ce.toLowerCase() !== "false") return true;
  const role = node.getAttribute?.("role");
  return role ? EDITABLE_ROLES.has(role.toLowerCase()) : false;
}

export function isEditableTarget(target: unknown): boolean {
  let node = target && typeof target === "object" ? (target as NodeLike) : null;
  // `contenteditable="false"` внутри редактора — всё равно внутри поля: идём до корня.
  for (let depth = 0; node && depth < 64; depth += 1) {
    if (editableSelf(node)) return true;
    node = node.parentElement ?? null;
  }
  return false;
}

/**
 * Открыто окно, боковая панель или меню (Radix ставит `role` только открытым) —
 * глобальные клавиши не срабатывают: у окна свой ввод.
 */
export const OPEN_LAYER_SELECTOR = "[role='dialog'], [role='alertdialog'], [role='menu']";

export function anyLayerOpen(doc: { querySelector: (s: string) => unknown } | null = typeof document === "undefined" ? null : document): boolean {
  return doc ? doc.querySelector(OPEN_LAYER_SELECTOR) !== null : false;
}
