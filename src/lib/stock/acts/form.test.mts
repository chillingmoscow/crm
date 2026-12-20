import { test } from "node:test";
import assert from "node:assert/strict";
import {
  actStatusView,
  emptyForm,
  emptyLine,
  fitWithin,
  formHasInput,
  lineIssue,
  parseActQuantity,
  quantityHint,
  quantityText,
  readFormDraft,
  setupBlocker,
  submitBlocker,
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
const form = (lines: ActFormLine[], over: Partial<ActForm> = {}): ActForm => ({ ...emptyForm(KEY, "x"), lines, ...over });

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

test("отправка: пустая форма, номер строки в тексте, брошенная пустая строка не мешает", () => {
  assert.equal(submitBlocker(form([emptyLine("a")]), reasons), "Добавьте позицию");
  assert.equal(submitBlocker(form([filled({ reasonExternalId: 1 })]), reasons), "Приложите фото");
  assert.equal(
    submitBlocker(form([filled(), filled({ key: "b", quantity: "" })]), reasons),
    "Позиция 2: укажите количество",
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
  assert.equal(readFormDraft({ ...ok, lines: [] }), null);
  // Правка без ревизии не восстанавливается: нечем проверить, что акт не меняли.
  assert.equal(readFormDraft({ ...ok, actId: P1, revision: null }), null);
  const edit = readFormDraft({ ...ok, actId: P1, revision: 3 });
  assert.equal(edit?.actId, P1);
  assert.equal(edit?.revision, 3);
  // Мусор в строке отбрасывается, строка остаётся.
  const dirty = readFormDraft({
    ...ok,
    lines: [{ key: "a", product: { id: "bad", name: "x" }, quantity: 5, reasonExternalId: -1, photos: [{ fileId: "bad", url: "/m" }] }],
  });
  assert.deepEqual(dirty?.lines[0], { key: "a", product: null, quantity: "", reasonExternalId: null, myFault: false, photos: [] });
});

test("финальное ревью п. 5: без склада или причин форма закрыта сразу", () => {
  const reason = { externalId: 1, title: "Бой посуды", photoRequired: false };
  const text = "Списание пока не настроено — обратитесь к управляющему";
  assert.equal(setupBlocker({ reasons: [reason], storeConfigured: true }), null);
  assert.equal(setupBlocker({ reasons: [reason], storeConfigured: false }), text);
  assert.equal(setupBlocker({ reasons: [], storeConfigured: true }), text);
});
