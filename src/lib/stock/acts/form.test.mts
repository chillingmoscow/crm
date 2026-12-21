import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addProduct,
  actStatusView,
  emptyForm,
  emptyLine,
  fitWithin,
  formHasInput,
  lineIssue,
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
const product = { id: P1, name: "Бокал", unitName: "шт", groupName: "Посуда", photoUrl: null };
const filled = (over: Partial<ActFormLine> = {}): ActFormLine => ({
  ...emptyLine("a"),
  product,
  quantity: "2",
  reasonExternalId: 2,
  ...over,
});
const form = (lines: ActFormLine[], over: Partial<ActForm> = {}): ActForm => ({ ...emptyForm(KEY), lines, ...over });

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

test("строка: позиция → количество → причина → обязательное фото", () => {
  assert.equal(lineIssue(emptyLine("a"), reasons), "product");
  assert.equal(lineIssue(filled({ quantity: "" }), reasons), "quantity");
  assert.equal(lineIssue(filled({ reasonExternalId: null }), reasons), "reason");
  // Скрытая причина (нет в списке видимых) — как не выбрана.
  assert.equal(lineIssue(filled({ reasonExternalId: 99 }), reasons), "reason");
  assert.equal(lineIssue(filled({ reasonExternalId: 1 }), reasons), "photo");
  assert.equal(lineIssue(filled({ reasonExternalId: 1, photos: [{ fileId: F1, url: "/m" }] }), reasons), null);
  assert.equal(lineIssue(filled(), reasons), null);
});

test("отправка: пустая форма, название позиции в тексте, брошенная пустая строка не мешает", () => {
  assert.equal(submitBlocker(form([emptyLine("a")]), reasons), "Добавьте позицию");
  assert.equal(submitBlocker(form([filled({ reasonExternalId: 1 })]), reasons), "Приложите фото");
  assert.equal(
    submitBlocker(form([filled(), filled({ key: "b", quantity: "" })]), reasons),
    "Бокал: укажите количество",
  );
  assert.equal(submitBlocker(form([filled(), emptyLine("b")]), reasons), null);
  assert.equal(submitBlocker(form([filled()], { comment: "x".repeat(1001) }), reasons), "Комментарий — не длиннее 1000 символов");
});

test("сохранение: только заполненные строки, количество числом, фото по порядку", () => {
  const lines = toSaveLines(
    form([filled({ quantity: "0,35", myFault: true, photos: [{ fileId: F1, url: "/m" }] }), emptyLine("b")]),
  );
  assert.deepEqual(lines, [{ productId: P1, quantity: 0.35, reasonExternalId: 2, myFault: true, photoFileIds: [F1] }]);
});

test("есть ли что терять", () => {
  assert.equal(formHasInput(form([emptyLine("a")])), false);
  assert.equal(formHasInput(form([emptyLine("a")], { comment: " " })), false);
  assert.equal(formHasInput(form([emptyLine("a")], { comment: "бой" })), true);
  assert.equal(formHasInput(form([{ ...emptyLine("a"), quantity: "1" }])), true);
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
  const ok = form([filled({ photos: [{ fileId: F1, url: "/m" }] })], { comment: "бой" });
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
  // Мусор в строке отбрасывается, строка остаётся; строка без позиции — нет: в форме ей нет места.
  const dirty = readFormDraft({
    ...ok,
    lines: [
      { key: "a", product, quantity: 5, reasonExternalId: -1, photos: [{ fileId: "bad", url: "/m" }] },
      { key: "b", product: { id: "bad", name: "x" }, quantity: "3" },
    ],
  });
  assert.deepEqual(dirty?.lines, [{ key: "a", product, quantity: "", reasonExternalId: null, myFault: false, photos: [] }]);
});

test("финальное ревью п. 5: без склада или причин форма закрыта сразу", () => {
  const reason = { externalId: 1, title: "Бой посуды", photoRequired: false };
  const text = "Списание пока не настроено — обратитесь к управляющему";
  assert.equal(setupBlocker({ reasons: [reason], storeConfigured: true }), null);
  assert.equal(setupBlocker({ reasons: [reason], storeConfigured: false }), text);
  assert.equal(setupBlocker({ reasons: [], storeConfigured: true }), text);
});

// ---------------------------------------------------------------------------
// Приготовление
// ---------------------------------------------------------------------------

const P2 = "44444444-4444-4444-8444-444444444444";
const syrup = { id: P2, name: "Сироп ванильный", unitName: "л", groupName: "Заготовки", photoUrl: null };
const cooked = (over: Partial<ActFormLine> = {}): ActFormLine => ({ ...emptyLine("c"), product: syrup, quantity: "0,35", ...over });
const cookingForm = (lines: ActFormLine[], over: Partial<ActForm> = {}): ActForm => ({
  ...emptyForm(KEY, "cooking"),
  lines,
  ...over,
});

test("приготовление: строке не нужны причина и фото", () => {
  assert.equal(lineIssue(cooked(), reasons, "cooking"), null);
  assert.equal(lineIssue(cooked({ quantity: "" }), reasons, "cooking"), "quantity");
  assert.equal(lineIssue({ ...emptyLine("c") }, reasons, "cooking"), "product");
  // Списание по-прежнему требует причину.
  assert.equal(lineIssue(cooked(), reasons), "reason");
});

test("приготовление: без причин в заведении форма открыта, без склада — закрыта", () => {
  assert.equal(setupBlocker({ reasons: [], storeConfigured: true }, "cooking"), null);
  assert.equal(
    setupBlocker({ reasons: [], storeConfigured: false }, "cooking"),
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
  assert.equal(submitBlocker(f, [], ready(true)), "У позиции нет техкарты в Quick Resto");
  assert.equal(submitBlocker(f, [], ready(false)), null);
  assert.equal(submitBlocker(f, [], { kind: "unavailable", sig, reason: "Quick Resto не подключён" }), null);
  // Состав ещё не посчитан или посчитан для прежнего ввода.
  assert.equal(submitBlocker(f, [], null), "Считаем состав…");
  assert.equal(submitBlocker(f, [], { ...ready(false), sig: "old" }), "Считаем состав…");
  // Номер позиции, если строк несколько.
  const two = cookingForm([cooked({ key: "a" }), cooked({ key: "b", quantity: "1" })]);
  const sig2 = cookingPreviewRequest(two).sig;
  assert.equal(
    submitBlocker(two, [], {
      kind: "ready",
      sig: sig2,
      lines: { a: { issue: null, components: [] }, b: { issue: "noTechCard", components: [] } },
    }),
    "Сироп ванильный: у позиции нет техкарты в Quick Resto",
  );
  // Сначала — чего не хватает в строке.
  assert.equal(submitBlocker(cookingForm([cooked({ quantity: "" })]), [], null), "Укажите количество");
});

test("приготовление: в сохранение не уходят причина и «по моей вине»", () => {
  const lines = toSaveLines(cookingForm([cooked({ reasonExternalId: 2, myFault: true })]));
  assert.deepEqual(lines, [{ productId: P2, quantity: 0.35, reasonExternalId: null, myFault: false, photoFileIds: [] }]);
});

test("черновик: вид сохраняется, старый черновик без вида — списание", () => {
  const ok = cookingForm([cooked()]);
  assert.deepEqual(readFormDraft(JSON.parse(JSON.stringify(ok))), ok);
  const legacy = JSON.parse(JSON.stringify(form([filled()]))) as Record<string, unknown>;
  delete legacy.kind;
  assert.equal(readFormDraft(legacy)?.kind, "writeoff");
  // Вид, которого форма не знает, — не списание: черновик не возвращается.
  assert.equal(readFormDraft({ ...legacy, kind: "processing" }), null);
  assert.equal(readFormDraft({ ...legacy, kind: 5 }), null);
  assert.equal(readFormDraft({ ...legacy, kind: "writeoff" })?.kind, "writeoff");
  // У приготовления причина и «по моей вине» из черновика не возвращаются.
  const dirty = readFormDraft({ ...ok, lines: [{ ...cooked(), reasonExternalId: 2, myFault: true }] });
  assert.equal(dirty?.lines[0].reasonExternalId, null);
  assert.equal(dirty?.lines[0].myFault, false);
});

test("финальное ревью II п. 5: отказ расчёта и отказ строки блокируют отправку своим текстом", () => {
  const f = cookingForm([cooked({ key: "a" })]);
  const { sig } = cookingPreviewRequest(f);
  assert.equal(submitBlocker(f, [], { kind: "refused", sig, reason: "Нет доступа к актам" }), "Нет доступа к актам");
  const line = (issue: "notLinked" | "notCookable") => ({ kind: "ready" as const, sig, lines: { a: { issue, components: [] } } });
  assert.equal(submitBlocker(f, [], line("notLinked")), "Позиция не связана с Quick Resto");
  assert.equal(submitBlocker(f, [], line("notCookable")), "Позицию нельзя приготовить");
  // Quick Resto не ответил — отправить можно, кроме строки с отказом, известным без него.
  assert.equal(submitBlocker(f, [], { kind: "unavailable", sig, reason: "Quick Resto не ответил вовремя" }), null);
  assert.equal(
    submitBlocker(f, [], { kind: "unavailable", sig, reason: "Нет связи с Quick Resto", issues: { a: "notLinked" } }),
    "Позиция не связана с Quick Resto",
  );
});

test("финальное ревью II п. 6: расход компонента — до 5 знаков, малое не превращается в 0", () => {
  assert.equal(formatComponentQuantity(0.0004, "кг"), "0,0004 кг");
  assert.equal(formatComponentQuantity(0.00778, "кг"), "0,00778 кг");
  assert.equal(formatComponentQuantity(0.35, "л"), "0,35 л");
  assert.equal(formatComponentQuantity(2, null), "2 ед.");
  assert.equal(formatComponentQuantity(0, "кг"), "0 кг");
  assert.equal(formatComponentQuantity(0.000001, "кг"), "< 0,00001 кг");
  assert.equal(formatComponentQuantity(-0.00278, "кг"), "-0,00278 кг");
  assert.equal(formatComponentQuantity(null, "кг"), "—");
});

test("бэклог II: крошечные значения — без «-< 0,00001», нехватка с точностью Quick Resto", () => {
  // Отрицательное, которое округляется в ноль (шум вычитания), — «0», не «-< 0,00001».
  assert.equal(formatComponentQuantity(-0.000001, "кг"), "0 кг");
  assert.equal(formatComponentQuantity(0.3 - 0.300001, "кг"), "0 кг");
  assert.equal(formatComponentQuantity(-0.00001, "кг"), "-0,00001 кг");
  // Половина — от нуля, шум плавающей точки не мешает.
  assert.equal(formatComponentQuantity(0.000015, "кг"), "0,00002 кг");
  assert.equal(formatComponentQuantity(0.000001, "кг"), "< 0,00001 кг");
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

test("позиция из поиска: штучной сразу 1, причина — как у предыдущей", () => {
  const first = addProduct(emptyForm(KEY), product, "a");
  assert.deepEqual(first.lines[0], { ...emptyLine("a"), product, quantity: "1" });
  const withReason = { ...first, lines: [{ ...first.lines[0], reasonExternalId: 2 }] };
  const second = addProduct(withReason, { ...product, name: "Мята", unitName: "кг" }, "b");
  assert.equal(second.lines.length, 2);
  assert.equal(second.lines[1].quantity, "");
  assert.equal(second.lines[1].reasonExternalId, 2);
  // У приготовления причины нет.
  assert.equal(addProduct({ ...withReason, kind: "cooking" }, product, "b").lines[1].reasonExternalId, null);
});
