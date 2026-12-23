import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import {
  alignOffsetToDraftText,
  getComposerCaretOffset,
  getComposerCaretRange,
  getComposerPlainText,
  getRememberedComposerCaret,
  insertIntoDraftText,
  rememberComposerCaret,
  rememberComposerCaretFromDocument,
  resetRememberedComposerCaret,
  resolveComposerInsertOffset,
  resolveComposerSelection,
  restoreComposerCaretInEditor,
} from "../src/frontend/composer-insert.ts";

function withDom(t: TestContext, html: string) {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url: "https://bb.test/" });
  const names = [
    "window",
    "document",
    "Element",
    "HTMLElement",
    "HTMLTextAreaElement",
    "HTMLInputElement",
    "Node",
    "NodeFilter",
  ] as const;
  for (const name of names) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    const value = name === "window" ? dom.window : name === "document" ? dom.window.document : dom.window[name];
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  t.after(() => {
    resetRememberedComposerCaret();
    dom.window.close();
  });
  return dom.window;
}

type FakeNode = {
  type: { name: string };
  isBlock?: boolean;
  isText?: boolean;
  text?: string;
  attrs?: Record<string, unknown>;
  nodeSize: number;
  childCount: number;
  child(i: number): FakeNode;
};

function pmText(text: string): FakeNode {
  return { type: { name: "text" }, isText: true, text, nodeSize: text.length, childCount: 0, child: () => { throw new Error("leaf"); } };
}
function pmHardBreak(): FakeNode {
  return { type: { name: "hardBreak" }, nodeSize: 1, childCount: 0, child: () => { throw new Error("leaf"); } };
}
function pmMention(serializedText: string): FakeNode {
  return { type: { name: "mention" }, attrs: { serializedText }, nodeSize: 1, childCount: 0, child: () => { throw new Error("leaf"); } };
}
function pmContainer(name: string, children: FakeNode[], isBlock = true): FakeNode {
  const innerSize = children.reduce((sum, item) => sum + item.nodeSize, 0);
  const nodeSize = name === "doc" ? innerSize : innerSize + 2;
  return { type: { name }, isBlock, nodeSize, childCount: children.length, child: (i) => children[i]! };
}

test("пустой черновик: расшифровка встаёт в начало", () => {
  const result = insertIntoDraftText("", "Привет", 0);
  assert.equal(result.text, "Привет");
  assert.equal(result.piece, "Привет");
  assert.equal(result.offset, 0);
});

test("каретка в середине: расшифровка встаёт на место курсора и добавляет пробелы", () => {
  const existing = "начало конец";
  const caret = existing.indexOf(" ");
  const result = insertIntoDraftText(existing, "середина", caret);
  assert.equal(result.text, "начало середина конец");
});

test("каретка в конце предложения: расшифровка дописывается после текста", () => {
  const result = insertIntoDraftText("Уже написано.", "продолжение", 13);
  assert.equal(result.text, "Уже написано. продолжение");
});

test("каретка в начале непустого текста: расшифровка перед текстом", () => {
  const result = insertIntoDraftText("уже было", "Сначала", 0);
  assert.equal(result.text, "Сначала уже было");
});

test("смещение за пределы строки сжимается", () => {
  const result = insertIntoDraftText("abc", "x", 99);
  assert.equal(result.text, "abc x");
  assert.equal(result.offset, 3);
});

test("без запомненной каретки вставка идёт в конец уже набранного текста", () => {
  resetRememberedComposerCaret();
  assert.equal(getRememberedComposerCaret(), null);
  assert.equal(resolveComposerInsertOffset(11), 11);
});

test("запомненная каретка ограничивает вставку внутри текста", () => {
  resetRememberedComposerCaret();
  rememberComposerCaret(4);
  assert.equal(getRememberedComposerCaret(), 4);
  assert.equal(resolveComposerInsertOffset(11), 4);
  assert.equal(resolveComposerInsertOffset(2), 2);
});

test("цитата сверху (DOM): каретка в пустом абзаце ниже цитаты вставляет текст под цитатой, а не внутрь неё", (t) => {
  const win = withDom(t, `
    <div data-promptbox>
      <div class="tiptap ProseMirror" contenteditable="true">
        <blockquote><p>Записывает только после вашего «да».</p></blockquote>
        <p id="below"><br class="ProseMirror-trailingBreak"></p>
      </div>
    </div>
  `);
  const editor = win.document.querySelector<HTMLElement>(".ProseMirror")!;
  const below = win.document.getElementById("below")!;
  const range = win.document.createRange();
  range.setStart(below, 0);
  range.collapse(true);
  win.getSelection()!.removeAllRanges();
  win.getSelection()!.addRange(range);

  // Вариант 1: черновик сразу после нажатия Quote в BB (`> цитата\n`)
  const draftSingleNewline = "> Записывает только после вашего «да».\n";
  const offsetSingle = getComposerCaretOffset(editor, draftSingleNewline);
  assert.equal(offsetSingle, draftSingleNewline.length);
  const insertedSingle = insertIntoDraftText(draftSingleNewline, "Ну, тут скорее не «да».", offsetSingle!);
  assert.equal(insertedSingle.text, "> Записывает только после вашего «да».\nНу, тут скорее не «да».");

  // Вариант 2: черновик после синхронизации TipTap (`> цитата\n\n`)
  const draftDoubleNewline = "> Записывает только после вашего «да».\n\n";
  const offsetDouble = getComposerCaretOffset(editor, draftDoubleNewline);
  assert.equal(offsetDouble, draftDoubleNewline.length);
  const insertedDouble = insertIntoDraftText(draftDoubleNewline, "Ну, тут скорее не «да».", offsetDouble!);
  assert.equal(insertedDouble.text, "> Записывает только после вашего «да».\n\nНу, тут скорее не «да».");
});

test("цитата сверху (TipTap ProseMirror): каретка под цитатой и в середине текста под цитатой", (t) => {
  const win = withDom(t, `
    <div data-promptbox>
      <div class="tiptap ProseMirror" contenteditable="true" tabindex="0"></div>
    </div>
  `);
  const editor = win.document.querySelector<HTMLElement>(".ProseMirror")!;
  editor.focus();

  const quote = pmContainer("blockquote", [pmContainer("paragraph", [pmText("Первая строка"), pmHardBreak(), pmText("Вторая строка")])]);
  const below = pmContainer("paragraph", [pmText("Начало и конец.")]);
  const doc = pmContainer("doc", [quote, below], false);
  // Позиция внутри `below`: quote.nodeSize (31) + 1 (вход в paragraph) + 7 ("Начало ") = 39
  const caretPos = quote.nodeSize + 1 + "Начало ".length;
  const setCalls: unknown[] = [];
  (editor as HTMLElement & { editor?: unknown }).editor = {
    state: { doc, selection: { from: caretPos, to: caretPos } },
    commands: { setTextSelection: (pos: unknown) => { setCalls.push(pos); return true; } },
  };

  const draft = "> Первая строка\n> Вторая строка\n\nНачало и конец.";
  assert.equal(getComposerPlainText(editor), draft);
  const offset = getComposerCaretOffset(editor, draft);
  assert.equal(offset, "> Первая строка\n> Вторая строка\n\nНачало ".length);
  const inserted = insertIntoDraftText(draft, "вставка", offset!);
  assert.equal(inserted.text, "> Первая строка\n> Вторая строка\n\nНачало вставка и конец.");

  // Проверяем обратное восстановление каретки в ProseMirror
  restoreComposerCaretInEditor(editor, draft, offset!);
  assert.deepEqual(setCalls, [caretPos]);
});

test("несколько абзацев и перенос <br>: каретка во втором абзаце не смещается назад", (t) => {
  const win = withDom(t, `
    <div data-promptbox>
      <div class="tiptap ProseMirror" contenteditable="true">
        <p>Первая строка.</p>
        <p id="p2">Вторая строка тут.</p>
      </div>
    </div>
  `);
  const editor = win.document.querySelector<HTMLElement>(".ProseMirror")!;
  const textNode = win.document.getElementById("p2")!.firstChild!;
  const range = win.document.createRange();
  range.setStart(textNode, "Вторая ".length);
  range.collapse(true);
  win.getSelection()!.removeAllRanges();
  win.getSelection()!.addRange(range);

  const draft = "Первая строка.\nВторая строка тут.";
  const offset = getComposerCaretOffset(editor, draft);
  assert.equal(offset, "Первая строка.\nВторая ".length);
  assert.equal(insertIntoDraftText(draft, "новая", offset!).text, "Первая строка.\nВторая новая строка тут.");
});

test("жесткий перенос <br> внутри абзаца: каретка в начале следующей строки учитывает \\n", (t) => {
  const win = withDom(t, `
    <div data-promptbox>
      <div class="tiptap ProseMirror" contenteditable="true">
        <p>Строка 1<br>Строка 2</p>
      </div>
    </div>
  `);
  const editor = win.document.querySelector<HTMLElement>(".ProseMirror")!;
  const line2 = editor.querySelector("p")!.childNodes[2]!;
  const range = win.document.createRange();
  range.setStart(line2, 0);
  range.collapse(true);
  win.getSelection()!.removeAllRanges();
  win.getSelection()!.addRange(range);

  const draft = "Строка 1\nСтрока 2";
  const offset = getComposerCaretOffset(editor, draft);
  assert.equal(offset, "Строка 1\n".length);
  assert.equal(insertIntoDraftText(draft, "Сначала", offset!).text, "Строка 1\nСначала Строка 2");
});

test("упоминание с отличающимся serializedText: каретка после пилюли не сдвигается внутрь неё", (t) => {
  const win = withDom(t, `
    <div data-promptbox>
      <div class="tiptap ProseMirror" contenteditable="true" tabindex="0"></div>
    </div>
  `);
  const editor = win.document.querySelector<HTMLElement>(".ProseMirror")!;
  editor.focus();

  const p = pmContainer("paragraph", [pmText("Проверь "), pmMention("@src/app.ts"), pmText(" дальше")]);
  const doc = pmContainer("doc", [p], false);
  // 1 (p) + 8 ("Проверь ") + 1 (mention) + 1 (" ") = 11 -> прямо перед "дальше"
  const pos = 1 + 8 + 1 + 1;
  (editor as HTMLElement & { editor?: unknown }).editor = {
    state: { doc, selection: { from: pos, to: pos } },
  };

  const draft = "Проверь @src/app.ts дальше";
  assert.equal(getComposerPlainText(editor), draft);
  const offset = getComposerCaretOffset(editor, draft);
  assert.equal(offset, "Проверь @src/app.ts ".length);
  assert.equal(insertIntoDraftText(draft, "срочно", offset!).text, "Проверь @src/app.ts срочно дальше");
});

test("мобильная/нефокусная цитата: синтетический selection TipTap внутри цитаты игнорируется", (t) => {
  const win = withDom(t, `
    <div data-promptbox>
      <div class="tiptap ProseMirror" contenteditable="true" tabindex="0"></div>
    </div>
  `);
  const editor = win.document.querySelector<HTMLElement>(".ProseMirror")!;
  // Редактор НЕ в фокусе (как на мобильном после Quote): TipTap setContent оставил selection=2 внутри цитаты
  const doc = pmContainer("doc", [
    pmContainer("blockquote", [pmContainer("paragraph", [pmText("Цитата сверху.")])]),
    pmContainer("paragraph", []),
  ], false);
  (editor as HTMLElement & { editor?: unknown }).editor = {
    state: { doc, selection: { from: 2, to: 2 } },
  };

  const draft = "> Цитата сверху.\n";
  const resolved = resolveComposerSelection(draft, { editor });
  assert.equal(resolved.explicit, false);
  assert.equal(resolved.from, draft.length);
  const inserted = insertIntoDraftText(draft, "Ответ ниже", resolved.from, resolved.to, { explicit: resolved.explicit });
  assert.equal(inserted.text, "> Цитата сверху.\nОтвет ниже");
});

test("нефокусная цитата без завершающего перевода строки получает перенос абзаца ниже цитаты", () => {
  const draft = "> Цитата без переноса.";
  const inserted = insertIntoDraftText(draft, "Ответ ниже", draft.length, draft.length, { explicit: false });
  assert.equal(inserted.text, "> Цитата без переноса.\n\nОтвет ниже");
  assert.equal(inserted.contentFrom, "> Цитата без переноса.\n\n".length);
});

test("выделенный фрагмент заменяется расшифровкой с сохранением пробелов", (t) => {
  const win = withDom(t, `
    <div data-promptbox>
      <div class="tiptap ProseMirror" contenteditable="true"><p>Привет старое слово мир</p></div>
    </div>
  `);
  const editor = win.document.querySelector<HTMLElement>(".ProseMirror")!;
  const textNode = editor.querySelector("p")!.firstChild!;
  const range = win.document.createRange();
  range.setStart(textNode, "Привет ".length);
  range.setEnd(textNode, "Привет старое слово".length);
  win.getSelection()!.removeAllRanges();
  win.getSelection()!.addRange(range);

  const draft = "Привет старое слово мир";
  const sel = getComposerCaretRange(editor, draft);
  assert.deepEqual(sel, { from: 7, to: 19 });
  const inserted = insertIntoDraftText(draft, "новое", sel!.from, sel!.to, { explicit: true });
  assert.equal(inserted.text, "Привет новое мир");
});

test("запомненная каретка сбрасывается, если черновик изменился (например, после отправки и новой цитаты)", (t) => {
  const win = withDom(t, `
    <div data-promptbox>
      <div class="tiptap ProseMirror" contenteditable="true"><p id="p">Старый текст</p></div>
    </div>
  `);
  const editor = win.document.querySelector<HTMLElement>(".ProseMirror")!;
  const p = win.document.getElementById("p")!;
  const range = win.document.createRange();
  range.setStart(p.firstChild!, 4);
  range.collapse(true);
  win.getSelection()!.removeAllRanges();
  win.getSelection()!.addRange(range);
  rememberComposerCaretFromDocument();

  // Сбрасываем DOM-выделение и меняем содержимое на новую цитату
  win.getSelection()!.removeAllRanges();
  editor.innerHTML = '<blockquote><p>Новая цитата.</p></blockquote><p><br class="ProseMirror-trailingBreak"></p>';

  const nextDraft = "> Новая цитата.\n";
  const resolved = resolveComposerSelection(nextDraft, { editor });
  assert.equal(resolved.explicit, false);
  assert.equal(resolved.from, nextDraft.length);
});

test("alignOffsetToDraftText выравнивает \\n\\n после цитаты к одиночному \\n в draft.text", () => {
  const serialized = "> Цитата\n\nПривет мир";
  const draft = "> Цитата\nПривет мир";
  assert.equal(alignOffsetToDraftText(serialized, "> Цитата\n\nПривет ".length, draft), "> Цитата\nПривет ".length);
  assert.equal(alignOffsetToDraftText(serialized, "> Цитата\n\n".length, draft), "> Цитата\n".length);
});
