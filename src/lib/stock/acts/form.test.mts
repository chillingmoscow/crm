import { test } from "node:test";
import assert from "node:assert/strict";
import {
  actWhen,
  addProduct,
  commentRequired,
  whenIssue,
  whenToMs,
  isPhoneUserAgent,
  photoRequired,
  actStatusView,
  emptyForm,
  emptyLine,
  fitWithin,
  formHasInput,
  parseActQuantity,
  quantityHint,
  quantityText,
  cookingPreviewRequest,
  readFormDraft,
  setupBlocker,
  submitBlocker,
  formatComponentQuantity,
  componentShort,
  actKindLabel,
  toSaveLines,
  type ActForm,
  type ActFormLine,
} from "./form.ts";

const KEY = "11111111-1111-4111-8111-111111111111";
const P1 = "22222222-2222-4222-8222-222222222222";
const F1 = "33333333-3333-4333-8333-333333333333";
const reasons = [
  { externalId: 1, title: "Бой посуды", photoRequired: true },
  { externalId: 2, title: "Расходные материалы", photoRequired: false },
];
const product = { id: P1, name: "Бокал", kind: "ingredient", unitName: "шт", groupName: "Посуда", photoUrl: null, photoFullUrl: null };
const filled = (over: Partial<ActFormLine> = {}): ActFormLine => ({
  ...emptyLine("a"),
  product,
  quantity: "2",
  ...over,
});
const form = (lines: ActFormLine[], over: Partial<ActForm> = {}): ActForm => ({ ...emptyForm(KEY), reasonExternalId: 2, lines, ...over });
/** Компьютер: фото и комментарий по желанию. Телефон — `phone`. */
const setup = { reasons, fromPhone: false };
const phone = { reasons, fromPhone: true };
const noReasons = { reasons: [], fromPhone: false };

test("количество: запятая и точка, до трёх знаков, предел 10 000", () => {
  assert.equal(parseActQuantity("0,35"), 0.35);
  assert.equal(parseActQuantity("2"), 2);
  assert.equal(parseActQuantity(" 1.5 "), 1.5);
  assert.equal(parseActQuantity(",5"), 0.5);
  assert.equal(parseActQuantity("10000"), 10000);
  assert.equal(parseActQuantity("10000,001"), null);
  assert.equal(parseActQuantity("0"), null);
  assert.equal(parseActQuantity("0,0001"), null);
  assert.equal(parseActQuantity("-1"), null);
  assert.equal(parseActQuantity("1,2,3"), null);
  assert.equal(parseActQuantity("abc"), null);
  assert.equal(parseActQuantity(""), null);
  assert.equal(quantityText(0.35), "0,35");
  assert.equal(quantityText(2), "2");
});

test("подсказка единицы — только для кг и л", () => {
  assert.equal(quantityHint("кг"), "0,35 = 350 г");
  assert.equal(quantityHint("Л"), "0,35 = 350 мл");
  assert.equal(quantityHint("шт"), null);
  assert.equal(quantityHint("порция"), null);
  assert.equal(quantityHint(null), null);
  // Начали вводить — показываем сам ввод в граммах; от килограмма и выше незачем.
  assert.equal(quantityHint("кг", "0,04"), "= 40 г");
  assert.equal(quantityHint("л", "0.5"), "= 500 мл");
  assert.equal(quantityHint("кг", "1,5"), null);
  assert.equal(quantityHint("кг", "abc"), null);
});

test("отправка: пустая форма, название позиции в тексте, причина и фото — на весь акт", () => {
  assert.equal(submitBlocker(form([]), setup), "Добавьте позицию");
  assert.equal(
    submitBlocker(form([filled(), filled({ key: "b", quantity: "" })]), setup),
    "Бокал: укажите количество",
  );
  assert.equal(submitBlocker(form([filled()], { reasonExternalId: null }), setup), "Выберите причину");
  // Скрытая причина (нет в списке видимых) — как не выбрана.
  assert.equal(submitBlocker(form([filled()], { reasonExternalId: 99 }), setup), "Выберите причину");
  // Причина стоит первой — о ней и пишем первой.
  assert.equal(submitBlocker(form([], { reasonExternalId: null }), setup), "Выберите причину");
  assert.equal(submitBlocker(form([filled(), filled({ key: "b" })]), setup), null);
  assert.equal(submitBlocker(form([filled()], { comment: "x".repeat(1001) }), setup), "Комментарий — не длиннее 1000 символов");
});

test("с телефона обязательны фото и комментарий, с компьютера и станции — нет", () => {
  const photos = [{ fileId: F1, url: "/m" }];
  const broken = form([filled()], { reasonExternalId: 1 });
  assert.equal(submitBlocker(broken, setup), null);
  assert.equal(submitBlocker(broken, phone), "Приложите фото");
  assert.equal(submitBlocker({ ...broken, photos }, phone), "Напишите в комментарии, что случилось");
  assert.equal(submitBlocker({ ...broken, photos, comment: "  " }, phone), "Напишите в комментарии, что случилось");
  assert.equal(submitBlocker({ ...broken, photos, comment: "Уронил поднос" }, phone), null);
  // Причина без фото: нужен только комментарий.
  assert.equal(photoRequired(form([filled()]), phone), false);
  assert.equal(commentRequired(form([filled()]), phone), true);
  // Правка: важно, откуда акт оформили, а не откуда правят.
  const edit = { ...broken, actId: P1, revision: 1 };
  assert.equal(submitBlocker(edit, phone), null);
  assert.equal(submitBlocker({ ...edit, fromPhone: true }, setup), "Приложите фото");
  assert.equal(commentRequired({ ...broken, kind: "cooking" }, phone), false);
});

test("дата акта: по поясу заведения, не в будущем и не старше года", () => {
  const tz = "Europe/Moscow";
  assert.deepEqual(actWhen("2026-12-20T21:30:00Z", tz), { date: "2026-12-21", time: "00:30" });
  assert.equal(whenToMs({ date: "2026-12-21", time: "00:30" }, tz), Date.parse("2026-12-20T21:30:00Z"));
  // Переход на летнее время в другом поясе.
  assert.equal(whenToMs({ date: "2026-07-01", time: "12:00" }, "Europe/Berlin"), Date.parse("2026-07-01T10:00:00Z"));
  assert.equal(whenToMs({ date: "2026-02-30", time: "12:00" }, tz), null);
  assert.equal(whenToMs({ date: "2026-12-21", time: "" }, tz), null);
  const now = Date.parse("2026-12-21T12:00:00Z");
  assert.equal(whenIssue(null, tz, now), null);
  assert.equal(whenIssue({ date: "2026-12-21", time: "15:00" }, tz, now), null);
  assert.equal(whenIssue({ date: "2026-11-05", time: "15:00" }, tz, now), null);
  assert.equal(whenIssue({ date: "2026-12-21", time: "15:10" }, tz, now), "Дата акта ещё не наступила");
  assert.equal(whenIssue({ date: "2025-12-01", time: "15:00" }, tz, now), "Дата акта — не раньше чем год назад");
  assert.equal(whenIssue({ date: "", time: "15:00" }, tz, now), "Укажите дату и время");
});

test("телефон — по строке браузера; планшет и компьютер — нет", () => {
  const phone = [
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36",
  ];
  const other = [
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
    "Mozilla/5.0 (iPad; CPU OS 12_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.0 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (Linux; Android 14; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
    "",
    null,
  ];
  for (const ua of phone) assert.equal(isPhoneUserAgent(ua), true, ua);
  for (const ua of other) assert.equal(isPhoneUserAgent(ua), false, String(ua));
});

test("сохранение: только заполненные строки, количество числом", () => {
  assert.deepEqual(toSaveLines(form([filled({ quantity: "0,35" }), emptyLine("b")])), [{ productId: P1, quantity: 0.35 }]);
});

test("есть ли что терять", () => {
  const blank = emptyForm(KEY);
  assert.equal(formHasInput(blank), false);
  assert.equal(formHasInput({ ...blank, comment: " " }), false);
  assert.equal(formHasInput({ ...blank, comment: "бой" }), true);
  assert.equal(formHasInput({ ...blank, reasonExternalId: 1 }), true);
  assert.equal(formHasInput({ ...blank, when: { date: "2026-12-20", time: "10:00" } }), true);
  assert.equal(formHasInput({ ...blank, lines: [filled()] }), true);
  assert.equal(formHasInput({ ...blank, photos: [{ fileId: F1, url: "/m" }] }), true);
});

test("статус для автора", () => {
  assert.equal(actStatusView("pending")?.label, "Ждёт проведения");
  assert.equal(actStatusView("posted")?.tone, "success");
  assert.equal(actStatusView("rejected")?.editable, false);
  for (const s of ["saved", "send_failed", "send_unknown"]) {
    const v = actStatusView(s);
    assert.equal(v?.label, "Не отправлен в Quick Resto");
    assert.equal(v?.resend, true);
    assert.equal(v?.editable, true);
  }
  assert.equal(actStatusView("posting")?.editable, false);
  assert.equal(actStatusView("deleted"), null);
});

test("сжатие: длинная сторона до 1600, без увеличения", () => {
  assert.deepEqual(fitWithin(4032, 3024), { width: 1600, height: 1200 });
  assert.deepEqual(fitWithin(3024, 4032), { width: 1200, height: 1600 });
  assert.deepEqual(fitWithin(800, 600), { width: 800, height: 600 });
  assert.deepEqual(fitWithin(0, 600), { width: 0, height: 0 });
  assert.deepEqual(fitWithin(10000, 10), { width: 1600, height: 2 });
});

test("черновик: целый возвращается, испорченный — нет", () => {
  const ok = form([filled()], { comment: "бой", photos: [{ fileId: F1, url: "/m" }], when: { date: "2026-12-20", time: "10:05" } });
  assert.deepEqual(readFormDraft(JSON.parse(JSON.stringify(ok))), ok);
  assert.equal(readFormDraft(null), null);
  assert.equal(readFormDraft({ ...ok, requestKey: "nope" }), null);
  assert.equal(readFormDraft({ ...ok, lines: "нет" }), null);
  // Форма без позиций, но с комментарием — тоже ввод.
  assert.deepEqual(readFormDraft({ ...ok, lines: [] })?.lines, []);
  // Правка без ревизии не восстанавливается: нечем проверить, что акт не меняли.
  assert.equal(readFormDraft({ ...ok, actId: P1, revision: null }), null);
  const edit = readFormDraft({ ...ok, actId: P1, revision: 3 });
  assert.equal(edit?.actId, P1);
  assert.equal(edit?.revision, 3);
  const phoneEdit = readFormDraft({ ...ok, actId: P1, revision: 3, occurredAt: "2026-12-19T10:00:00Z", fromPhone: true });
  assert.equal(phoneEdit?.occurredAt, "2026-12-19T10:00:00Z");
  assert.equal(phoneEdit?.fromPhone, true);
  // Мусор в строке отбрасывается, строка остаётся; строка без позиции — нет: в форме ей нет места.
  const dirty = readFormDraft({
    ...ok,
    reasonExternalId: -1,
    photos: [{ fileId: "bad", url: "/m" }],
    lines: [
      { key: "a", product, quantity: 5 },
      { key: "b", product: { id: "bad", name: "x" }, quantity: "3" },
    ],
  });
  assert.deepEqual(dirty?.lines, [{ key: "a", product, quantity: "" }]);
  assert.equal(dirty?.reasonExternalId, null);
  assert.deepEqual(dirty?.photos, []);
});

test("черновик прежней формы: причина и фото из строк поднимаются на акт", () => {
  const photo = { fileId: F1, url: "/m" };
  const old = (reasonB: number) => ({
    requestKey: KEY,
    kind: "writeoff",
    lines: [
      { key: "a", product, quantity: "1", reasonExternalId: 1, myFault: true, photos: [photo] },
      { key: "b", product, quantity: "2", reasonExternalId: reasonB, photos: [] },
    ],
    comment: "",
  });
  assert.equal(readFormDraft(old(1))?.reasonExternalId, 1);
  assert.deepEqual(readFormDraft(old(1))?.photos, [photo]);
  // Причины разные — выбрать заново.
  assert.equal(readFormDraft(old(2))?.reasonExternalId, null);
});

test("финальное ревью п. 5: без склада или причин форма закрыта сразу", () => {
  const reason = { externalId: 1, title: "Бой посуды", photoRequired: false };
  const text = "Списание пока не настроено — обратитесь к управляющему";
  assert.equal(setupBlocker({ reasons: [reason], storeConfigured: true, fromPhone: false, timezone: "UTC", canPost: false }), null);
  assert.equal(setupBlocker({ reasons: [reason], storeConfigured: false, fromPhone: false, timezone: "UTC", canPost: false }), text);
  assert.equal(setupBlocker({ reasons: [], storeConfigured: true, fromPhone: false, timezone: "UTC", canPost: false }), text);
});

// ---------------------------------------------------------------------------
// Приготовление
// ---------------------------------------------------------------------------

const P2 = "44444444-4444-4444-8444-444444444444";
const syrup = { id: P2, name: "Сироп ванильный", kind: "semi_finished", unitName: "л", groupName: "Заготовки", photoUrl: null, photoFullUrl: null };
const cooked = (over: Partial<ActFormLine> = {}): ActFormLine => ({ ...emptyLine("c"), product: syrup, quantity: "0,35", ...over });
const cookingForm = (lines: ActFormLine[], over: Partial<ActForm> = {}): ActForm => ({
  ...emptyForm(KEY, "cooking"),
  lines,
  ...over,
});

test("приготовление: без причин в заведении форма открыта, без склада — закрыта", () => {
  assert.equal(setupBlocker({ reasons: [], storeConfigured: true, fromPhone: false, timezone: "UTC", canPost: false }, "cooking"), null);
  assert.equal(
    setupBlocker({ reasons: [], storeConfigured: false, fromPhone: false, timezone: "UTC", canPost: false }, "cooking"),
    "Приготовление пока не настроено — обратитесь к управляющему",
  );
});

test("приготовление: состав считается по заполненным строкам, ответ — по порядку строк", () => {
  const f = cookingForm([cooked({ key: "a" }), cooked({ key: "b", quantity: "1" }), cooked({ key: "c", quantity: "" })]);
  const req = cookingPreviewRequest(f);
  assert.deepEqual(req.keys, ["a", "b"]);
  assert.deepEqual(req.lines, [
    { productId: P2, quantity: 0.35 },
    { productId: P2, quantity: 1 },
  ]);
  assert.notEqual(req.sig, cookingPreviewRequest(cookingForm([cooked({ key: "a" })])).sig);
  assert.equal(cookingPreviewRequest(cookingForm([emptyLine("a")])).sig, "");
});

test("приготовление: без техкарты отправить нельзя, без связи с Quick Resto — можно", () => {
  const f = cookingForm([cooked({ key: "a" })]);
  const { sig } = cookingPreviewRequest(f);
  const ready = (noTechCard: boolean) => ({
    kind: "ready" as const,
    sig,
    lines: { a: { issue: noTechCard ? ("noTechCard" as const) : null, components: [] } },
  });
  assert.equal(submitBlocker(f, noReasons, ready(true)), "У позиции нет техкарты в Quick Resto");
  assert.equal(submitBlocker(f, noReasons, ready(false)), null);
  assert.equal(submitBlocker(f, noReasons, { kind: "unavailable", sig, reason: "Quick Resto не подключён" }), null);
  // Состав ещё не посчитан или посчитан для прежнего ввода.
  assert.equal(submitBlocker(f, noReasons, null), "Считаем состав…");
  assert.equal(submitBlocker(f, noReasons, { ...ready(false), sig: "old" }), "Считаем состав…");
  // Номер позиции, если строк несколько.
  const two = cookingForm([cooked({ key: "a" }), cooked({ key: "b", quantity: "1" })]);
  const sig2 = cookingPreviewRequest(two).sig;
  assert.equal(
    submitBlocker(two, noReasons, {
      kind: "ready",
      sig: sig2,
      lines: { a: { issue: null, components: [] }, b: { issue: "noTechCard", components: [] } },
    }),
    "Сироп ванильный: у позиции нет техкарты в Quick Resto",
  );
  // Сначала — чего не хватает в строке.
  assert.equal(submitBlocker(cookingForm([cooked({ quantity: "" })]), noReasons, null), "Укажите количество");
});

test("черновик: вид сохраняется, старый черновик без вида — списание", () => {
  const ok = cookingForm([cooked()]);
  assert.deepEqual(readFormDraft(JSON.parse(JSON.stringify(ok))), ok);
  const legacy = JSON.parse(JSON.stringify(form([filled()]))) as Record<string, unknown>;
  delete legacy.kind;
  assert.equal(readFormDraft(legacy)?.kind, "writeoff");
  // Вид, которого форма не знает, — не списание: черновик не возвращается.
  assert.equal(readFormDraft({ ...legacy, kind: "transfer" }), null);
  assert.equal(readFormDraft({ ...legacy, kind: "processing" })?.kind, "processing");
  assert.equal(readFormDraft({ ...legacy, kind: 5 }), null);
  assert.equal(readFormDraft({ ...legacy, kind: "writeoff" })?.kind, "writeoff");
  // У приготовления причина из черновика не возвращается.
  assert.equal(readFormDraft({ ...ok, reasonExternalId: 2 })?.reasonExternalId, null);
});

test("финальное ревью II п. 5: отказ расчёта и отказ строки блокируют отправку своим текстом", () => {
  const f = cookingForm([cooked({ key: "a" })]);
  const { sig } = cookingPreviewRequest(f);
  assert.equal(submitBlocker(f, noReasons, { kind: "refused", sig, reason: "Нет доступа к актам" }), "Нет доступа к актам");
  const line = (issue: "notLinked" | "notCookable") => ({ kind: "ready" as const, sig, lines: { a: { issue, components: [] } } });
  assert.equal(submitBlocker(f, noReasons, line("notLinked")), "Позиция не связана с Quick Resto");
  assert.equal(submitBlocker(f, noReasons, line("notCookable")), "Позицию нельзя приготовить");
  // Quick Resto не ответил — отправить можно, кроме строки с отказом, известным без него.
  assert.equal(submitBlocker(f, noReasons, { kind: "unavailable", sig, reason: "Quick Resto не ответил вовремя" }), null);
  assert.equal(
    submitBlocker(f, noReasons, { kind: "unavailable", sig, reason: "Нет связи с Quick Resto", issues: { a: "notLinked" } }),
    "Позиция не связана с Quick Resto",
  );
});

test("финальное ревью II п. 6: расход компонента — точность Quick Resto, малое не превращается в 0", () => {
  assert.equal(formatComponentQuantity(0.0004, "кг"), "0,4 г");
  assert.equal(formatComponentQuantity(0.00778, "кг"), "7,78 г");
  assert.equal(formatComponentQuantity(0.35, "л"), "350 мл");
  assert.equal(formatComponentQuantity(2, null), "2 ед.");
  assert.equal(formatComponentQuantity(1.33333, "шт"), "1,33333 шт");
  assert.equal(formatComponentQuantity(0, "кг"), "0 г");
  assert.equal(formatComponentQuantity(0.000001, "кг"), "< 0,01 г");
  assert.equal(formatComponentQuantity(0.000001, "шт"), "< 0,00001 шт");
  assert.equal(formatComponentQuantity(-0.00278, "кг"), "-2,78 г");
  assert.equal(formatComponentQuantity(null, "кг"), "—");
});

test("состав в граммах и миллилитрах: остаток склада и расход техкарты", () => {
  const nb = (t: string) => t.replace(/\u00a0/g, " ");
  assert.equal(nb(formatComponentQuantity(2.79975, "кг")), "2 799,75 г");
  assert.equal(formatComponentQuantity(0.00167, "л"), "1,67 мл");
  assert.equal(formatComponentQuantity(0.08889, "Кг."), "88,89 г");
  // Шум плавающей точки после умножения не вылезает хвостом.
  assert.equal(nb(formatComponentQuantity(2.79975 - 0.08889, "кг")), "2 710,86 г");
});

test("бэклог II: крошечные значения — без «-< 0,00001», нехватка с точностью Quick Resto", () => {
  // Отрицательное, которое округляется в ноль (шум вычитания), — «0», не «-< 0,01».
  assert.equal(formatComponentQuantity(-0.000001, "кг"), "0 г");
  assert.equal(formatComponentQuantity(0.3 - 0.300001, "кг"), "0 г");
  assert.equal(formatComponentQuantity(-0.000001, "шт"), "0 шт");
  assert.equal(formatComponentQuantity(-0.00001, "кг"), "-0,01 г");
  assert.equal(formatComponentQuantity(-0.00001, "шт"), "-0,00001 шт");
  // Половина — от нуля, шум плавающей точки не мешает.
  assert.equal(formatComponentQuantity(0.000015, "кг"), "0,02 г");
  assert.equal(formatComponentQuantity(0.000015, "шт"), "0,00002 шт");
  assert.equal(formatComponentQuantity(0.000001, "кг"), "< 0,01 г");
  // Нехватка, которая округляется в ноль, — не нехватка.
  const c = (quantity: number, storeQuantity: number | null) => ({ name: "Сахар", unitName: "кг", quantity, storeQuantity });
  assert.equal(componentShort(c(0.30001, 0.300006)), false);
  assert.equal(componentShort(c(0.30001, 0.3)), true);
  assert.equal(componentShort(c(0.3, null)), false);
});

test("бэклог II: подпись вида акта — из одного словаря, незнакомый вид — «Акт»", () => {
  assert.equal(actKindLabel("writeoff"), "Списание");
  assert.equal(actKindLabel("cooking"), "Приготовление");
  assert.equal(actKindLabel("processing"), "Переработка");
  assert.equal(actKindLabel("toString"), "Акт");
  assert.equal(actKindLabel("other"), "Акт");
});

test("позиция из поиска: штучной сразу 1, у остальных количество вводят", () => {
  const first = addProduct(emptyForm(KEY), product, "a");
  assert.deepEqual(first.lines, [{ key: "a", product, quantity: "1" }]);
  assert.equal(addProduct(first, { ...product, unitName: "кг" }, "b").lines[1].quantity, "");
});
