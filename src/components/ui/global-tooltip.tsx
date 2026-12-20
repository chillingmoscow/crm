"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * GlobalTooltip — единый источник подсказок для всего приложения.
 *
 * Зачем существует: CSS-`::after`-тултипы (старый подход через
 * `[data-tip]:hover::after`) обрезались ЛЮБЫМ родителем с `overflow`
 * (сайдбар, скролл-контейнеры, dropdown'ы) и прятались за соседними
 * элементами. Портальный рендер в `document.body` с `position: fixed`
 * не обрезается ничем и не зависит от stacking-контекста.
 *
 * Контракт разметки:
 *  - `data-tip="Текст"` на любом интерактивном элементе → подсказка.
 *  - `data-tip-sub="Доп. строка"` (опц.) → серая вторая строка
 *    (шорткат / пояснение), как у IconTooltip.
 *  - `data-tip-overflow` (опц.) → подсказка только когда текст элемента
 *    обрезан (truncate). Для имён и названий в таблицах: полностью
 *    видимый текст не дублируем. Если `data-tip` совпадает с текстом
 *    элемента, это поведение включается само, флаг не нужен.
 *  - Кнопки BlockNote side-menu (drag-handle / «+») разметку которых
 *    мы не контролируем — подхватываются по `aria-label`.
 *
 * Один стиль, одна задержка — синхронно со shadcn Tooltip
 * (components/ui/tooltip.tsx) и TooltipProvider (~500мс).
 *
 * Касание (телефон, планшет станции): наведения нет, а прежде подсказку
 * гасило само касание — сведения в `data-tip` («Смена сейчас»: кто и до
 * скольки) были недоступны. Теперь:
 *  - касание обычного текста или значка с подсказкой показывает её сразу
 *    (повторное касание того же места прячет);
 *  - у кнопки и ссылки касание — это действие, подсказка открывается
 *    долгим нажатием (500 мс), а действие после него не срабатывает;
 *  - подсказка встаёт над элементом (под ним палец) и прячется через 4 с,
 *    по касанию в другом месте или прокрутке.
 */

const DELAY_MS = 500;
const TOUCH_HIDE_MS = 4000;
/** Элементы, у которых касание — действие: им подсказка — по долгому нажатию. */
const INTERACTIVE_SELECTOR =
  'button, a[href], input, select, textarea, label, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"], [role="option"], [contenteditable="true"]';
const SIDE_MENU_SELECTOR = ".bn-side-menu .bn-button[aria-label]";

type Resolved = { el: HTMLElement; label: string; sub: string | null };

/**
 * Касание этого места — действие (кнопка, ссылка, поле или нажимаемая карточка
 * с `cursor: pointer`, курсор наследуется): подсказка только по долгому нажатию.
 * Иначе тап по имени в карточке списка и открывал бы запись, и показывал подсказку.
 */
function tapIsAction(el: HTMLElement): boolean {
  return !!el.closest(INTERACTIVE_SELECTOR) || getComputedStyle(el).cursor === "pointer";
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim().toLocaleLowerCase("ru");

/** Подсказка дословно повторяет текст элемента (без учёта пробелов и регистра). */
function sameText(label: string, text: string | null): boolean {
  return !!text && squash(label) === squash(text);
}

function resolve(node: EventTarget | null): Resolved | null {
  if (!(node instanceof Element)) return null;

  const dataEl = node.closest<HTMLElement>("[data-tip]");
  if (dataEl) {
    const label = dataEl.getAttribute("data-tip");
    // Подсказка, которая повторяет видимый текст элемента, нужна только
    // когда текст обрезан. Иначе она всплывает на каждом имени в таблице и
    // ничего не добавляет. Правило общее, а не флаг на каждом месте вызова:
    // так новые `data-tip={name}` не вернут проблему.
    // Если есть вторая строка (`data-tip-sub`), подсказка что-то добавляет к
    // видимому тексту (например, как сработает сортировка) — показываем всегда.
    const overflowOnly =
      dataEl.hasAttribute("data-tip-overflow") ||
      (!!label && sameText(label, dataEl.textContent) && !dataEl.hasAttribute("data-tip-sub"));
    const clipped = !overflowOnly ||
      dataEl.scrollWidth > dataEl.clientWidth || dataEl.scrollHeight > dataEl.clientHeight;
    if (label && label.trim() && clipped) {
      return { el: dataEl, label, sub: dataEl.getAttribute("data-tip-sub") };
    }
  }

  const sideEl = node.closest<HTMLElement>(SIDE_MENU_SELECTOR);
  if (sideEl) {
    const label = sideEl.getAttribute("aria-label");
    if (label && label.trim()) return { el: sideEl, label, sub: null };
  }

  return null;
}

type TipState = { label: string; sub: string | null; rect: DOMRect; above?: boolean };

export function GlobalTooltip() {
  const [tip, setTip] = useState<TipState | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(
    null,
  );
  const tipRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const elRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const clearTimer = () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
    const hide = () => {
      clearTimer();
      elRef.current = null;
      setTip(null);
      setCoords(null);
    };
    const show = (found: Resolved, above = false) => {
      if (!found.el.isConnected) return;
      elRef.current = found.el;
      setCoords(null);
      setTip({ label: found.label, sub: found.sub, rect: found.el.getBoundingClientRect(), above });
    };

    // ── Касание ────────────────────────────────────────────────────────────
    // Подсказка, открытая касанием: на какой элемент и когда спрятать.
    let touchShown: HTMLElement | null = null;
    let touchHideTimer: ReturnType<typeof setTimeout> | null = null;
    // Элемент подсказки ушёл со страницы (тап открыл другую запись) — прячем
    // сразу, а не через 4 с поверх новой страницы.
    const gone = new MutationObserver(() => {
      if (touchShown && !touchShown.isConnected) hideTouch();
    });
    let pressTimer: ReturnType<typeof setTimeout> | null = null;
    // Начало касания: где, когда и над какой подсказкой. Короткое касание без
    // сдвига — «тап»; ловим его по pointerup, а не по click: iOS не шлёт click
    // по тапу на обычный текст без `cursor: pointer` (docs/mobile-web.md).
    let pressStart: { x: number; y: number; at: number; found: Resolved | null } | null = null;
    // Последнее касание — чтобы фокус после него не открывал подсказку как с клавиатуры.
    let lastTouchAt = 0;
    // Долгое нажатие показало подсказку — следующий click (действие кнопки) гасим.
    let swallowClick = false;
    const isTouch = (event: Event) => {
      const type = (event as PointerEvent).pointerType;
      return type === "touch" || type === "pen";
    };
    const clearPress = () => {
      if (pressTimer) clearTimeout(pressTimer);
      pressTimer = null;
      pressStart = null;
    };
    const hideTouch = () => {
      if (touchHideTimer) clearTimeout(touchHideTimer);
      touchHideTimer = null;
      touchShown = null;
      gone.disconnect();
      hide();
    };
    const showTouch = (found: Resolved) => {
      if (touchHideTimer) clearTimeout(touchHideTimer);
      touchShown = found.el;
      show(found, true);
      touchHideTimer = setTimeout(hideTouch, TOUCH_HIDE_MS);
      gone.disconnect();
      gone.observe(document.body, { childList: true, subtree: true });
    };

    const onPointerDown = (event: Event) => {
      if (!isTouch(event)) {
        hideTouch();
        return;
      }
      lastTouchAt = Date.now();
      // click после долгого нажатия мог не прийти (палец сдвинулся) — не гасим следующий.
      swallowClick = false;
      clearTimer();
      clearPress();
      const found = resolve(event.target);
      // Касание мимо открытой подсказки её прячет; по тому же элементу —
      // решает pointerup (повторное касание прячет).
      if (touchShown && (!found || found.el !== touchShown)) hideTouch();
      const { clientX, clientY } = event as PointerEvent;
      pressStart = { x: clientX, y: clientY, at: Date.now(), found };
      if (!found || !tapIsAction(found.el)) return;
      pressTimer = setTimeout(() => {
        pressTimer = null;
        swallowClick = true;
        showTouch(found);
      }, DELAY_MS);
    };
    const onPointerMove = (event: Event) => {
      if (!pressStart || !isTouch(event)) return;
      const { clientX, clientY } = event as PointerEvent;
      // Палец поехал — это прокрутка, а не долгое нажатие.
      if (Math.hypot(clientX - pressStart.x, clientY - pressStart.y) > 10) clearPress();
    };
    const onPointerUp = (event: Event) => {
      const start = pressStart;
      clearPress();
      if (!start || !isTouch(event) || swallowClick) return;
      const found = start.found;
      // Тап — по тексту или значку, не по кнопке: у кнопки касание — действие.
      if (!found || tapIsAction(found.el)) return;
      if (Date.now() - start.at >= DELAY_MS) return;
      if (touchShown === found.el) hideTouch();
      else showTouch(found);
    };
    const onPointerCancel = () => clearPress();
    const onClick = (event: Event) => {
      if (!swallowClick) return;
      swallowClick = false;
      event.preventDefault();
      event.stopPropagation();
    };

    const onOver = (event: Event) => {
      // Касание даёт pointerover перед каждым нажатием — подсказки касанием
      // ведут onPointerDown / onClick.
      // Только палец: у стилуса с наведением (Apple Pencil) подсказка по наведению остаётся.
      if (event.type === "pointerover" && (event as PointerEvent).pointerType === "touch") return;
      // Фокус от касания (Android фокусирует кнопку по тапу) — не клавиатура.
      if (event.type === "focusin" && Date.now() - lastTouchAt < 1000) return;
      const found = resolve(event.target);
      if (!found) return;
      if (elRef.current === found.el) return;
      clearTimer();
      elRef.current = found.el;
      timerRef.current = setTimeout(() => {
        if (!found.el.isConnected) return;
        setCoords(null);
        setTip({
          label: found.label,
          sub: found.sub,
          rect: found.el.getBoundingClientRect(),
        });
      }, DELAY_MS);
    };

    const onOut = (event: Event) => {
      if (event.type === "pointerout" && (event as PointerEvent).pointerType === "touch") return;
      const el = elRef.current;
      if (!el) return;
      const related = (event as PointerEvent).relatedTarget;
      if (related instanceof Node && el.contains(related)) return;
      hide();
    };

    const onKeyDown = (event: Event) => {
      if ((event as KeyboardEvent).key === "Escape") hideTouch();
    };
    // Открытую касанием подсказку не гасит потеря фокуса (касание текста
    // снимает фокус с поля), только прокрутка, другое касание или таймер.
    const onFocusOut = () => {
      if (!touchShown) hide();
    };
    const onScroll = () => {
      clearPress();
      hideTouch();
    };

    document.addEventListener("pointerover", onOver, true);
    document.addEventListener("pointerout", onOut, true);
    document.addEventListener("focusin", onOver, true);
    document.addEventListener("focusout", onFocusOut, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointermove", onPointerMove, true);
    document.addEventListener("pointerup", onPointerUp, true);
    document.addEventListener("pointercancel", onPointerCancel, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("scroll", onScroll, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", hideTouch);

    return () => {
      clearTimer();
      clearPress();
      if (touchHideTimer) clearTimeout(touchHideTimer);
      gone.disconnect();
      document.removeEventListener("pointermove", onPointerMove, true);
      document.removeEventListener("pointerup", onPointerUp, true);
      document.removeEventListener("pointercancel", onPointerCancel, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("pointerover", onOver, true);
      document.removeEventListener("pointerout", onOut, true);
      document.removeEventListener("focusin", onOver, true);
      document.removeEventListener("focusout", onFocusOut, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", hideTouch);
    };
  }, []);

  useLayoutEffect(() => {
    if (!tip || !tipRef.current) return;
    const box = tipRef.current.getBoundingClientRect();
    const gap = 6;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const above = tip.rect.top - box.height - gap;
    const below = tip.rect.bottom + gap;
    let top: number;
    // После касания — над элементом: под ним палец.
    if (tip.above && above >= 4) top = above;
    else if (below + box.height <= vh - 4) top = below;
    else top = above >= 4 ? above : Math.max(4, vh - box.height - 4);
    let left = tip.rect.left + tip.rect.width / 2 - box.width / 2;
    left = Math.max(4, Math.min(left, vw - box.width - 4));

    setCoords({ top, left });
  }, [tip]);

  if (!tip) return null;

  return createPortal(
    <div
      ref={tipRef}
      role="tooltip"
      style={{
        position: "fixed",
        top: coords?.top ?? -9999,
        left: coords?.left ?? -9999,
        zIndex: 2147483647,
        visibility: coords ? "visible" : "hidden",
        pointerEvents: "none",
        maxWidth: 280,
      }}
      className="rounded-md bg-neutral-900 px-3 py-1.5 shadow-lg motion-popper-in"
    >
      <span className="block text-xs font-semibold leading-tight text-neutral-50">
        {tip.label}
      </span>
      {tip.sub && (
        <span className="mt-0.5 block whitespace-pre-line text-xs font-normal leading-tight text-neutral-200">
          {tip.sub}
        </span>
      )}
    </div>,
    document.body,
  );
}
