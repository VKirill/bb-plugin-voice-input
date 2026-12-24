// Вставка расшифровки в поле композера BB в позицию каретки.
// Черновик и живой редактор должны получать один и тот же кусок текста
// с учётом разметки ProseMirror (цитаты, абзацы, переносы, упоминания).

export const COMPOSER_EDITOR_SELECTOR =
  '[data-promptbox] .tiptap.ProseMirror, [data-promptbox] textarea, [data-promptbox] [contenteditable="true"]';

export type ComposerCaretRange = {
  from: number;
  to: number;
};

export type ResolvedComposerSelection = ComposerCaretRange & {
  /** Пользователь (или активный редактор) явно задал позицию вертикальной черты. */
  explicit: boolean;
};

type ProseMirrorNodeLike = {
  type: { name: string };
  isBlock?: boolean;
  isText?: boolean;
  text?: string | null;
  attrs?: Record<string, unknown> | null;
  nodeSize: number;
  childCount: number;
  child(index: number): ProseMirrorNodeLike;
};

type TipTapEditorLike = {
  isDestroyed?: boolean;
  state: {
    doc: ProseMirrorNodeLike;
    selection: { from: number; to: number };
  };
  commands?: {
    setTextSelection?: (pos: number | { from: number; to: number }) => boolean;
  };
};

type OffsetSegment = {
  textFrom: number;
  textTo: number;
  docFrom: number;
  docTo: number;
  kind: "text" | "mention" | "hardBreak";
};

type BoundaryPoint = {
  docPos: number;
  textOffset: number;
};

type SerializedProseMirror = {
  text: string;
  segments: OffsetSegment[];
  boundaries: BoundaryPoint[];
};

type RememberedEditorCaret = {
  range: ComposerCaretRange;
  text: string;
};

const WORD_CHARACTER_AT_START = /^[\p{L}\p{N}]/u;
const WORD_CHARACTER_AT_END = /[\p{L}\p{N}]$/u;
const BLOCK_ELEMENT_TAGS = new Set(["P", "DIV", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "PRE", "SECTION", "ARTICLE"]);
const TRAILING_BLOCKQUOTE_LINE = /(?:^|\n)>(?: [^\n]*)?$/;

let rememberedCaret: number | null = null;
let rememberedByEditor = new WeakMap<HTMLElement, RememberedEditorCaret>();

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

export function rememberComposerCaret(offset: number | null): void {
  if (offset === null || offset < 0) return;
  rememberedCaret = offset;
}

export function resetRememberedComposerCaret(): void {
  rememberedCaret = null;
  rememberedByEditor = new WeakMap<HTMLElement, RememberedEditorCaret>();
}

export function getRememberedComposerCaret(): number | null {
  return rememberedCaret;
}

export function rememberEditorCaret(editor: HTMLElement, range: ComposerCaretRange, text: string): void {
  const from = clamp(range.from, 0, text.length);
  const to = clamp(range.to, from, text.length);
  rememberedByEditor.set(editor, { range: { from, to }, text });
  rememberedCaret = from;
}

export function insertIntoDraftText(
  existing: string,
  transcript: string,
  offset: number,
  endOffset: number = offset,
  options?: { explicit?: boolean },
): { text: string; piece: string; offset: number; endOffset: number; contentFrom: number; caretAfter: number } {
  const insert = transcript.trim();
  const clampedFrom = clamp(offset, 0, existing.length);
  const clampedTo = clamp(endOffset, clampedFrom, existing.length);
  if (!insert) {
    return {
      text: existing,
      piece: "",
      offset: clampedFrom,
      endOffset: clampedTo,
      contentFrom: clampedFrom,
      caretAfter: clampedFrom,
    };
  }

  const before = existing.slice(0, clampedFrom);
  const after = existing.slice(clampedTo);
  let piece = insert;

  // Если фокус не стоял в редакторе и черновик заканчивается строкой цитаты без
  // перевода строки, вставляем ниже цитаты, а не дописываем внутрь неё.
  if (options?.explicit === false && after.length === 0 && TRAILING_BLOCKQUOTE_LINE.test(before)) {
    piece = `\n\n${piece}`;
  } else {
    if (before && !/\s$/.test(before) && !/^\s/.test(piece)) {
      piece = ` ${piece}`;
    }
    if (after && !/^\s/.test(after) && !/\s$/.test(piece)) {
      piece = `${piece} `;
    }
  }

  const leadingWhitespace = piece.length - piece.trimStart().length;
  const contentFrom = clampedFrom + leadingWhitespace;
  const caretAfter = contentFrom + insert.length;

  return {
    text: before + piece + after,
    piece,
    offset: clampedFrom,
    endOffset: clampedTo,
    contentFrom,
    caretAfter,
  };
}

function isTextField(editor: HTMLElement): editor is HTMLTextAreaElement | HTMLInputElement {
  return (
    (typeof HTMLTextAreaElement !== "undefined" && editor instanceof HTMLTextAreaElement) ||
    (typeof HTMLInputElement !== "undefined" && editor instanceof HTMLInputElement)
  );
}

function getTipTapEditor(editor: HTMLElement): TipTapEditorLike | null {
  const candidate = (editor as HTMLElement & { editor?: unknown }).editor;
  if (!candidate || typeof candidate !== "object") return null;
  const tiptap = candidate as Partial<TipTapEditorLike>;
  if (tiptap.isDestroyed) return null;
  if (!tiptap.state || !tiptap.state.doc || !tiptap.state.selection) return null;
  if (typeof tiptap.state.selection.from !== "number" || typeof tiptap.state.selection.to !== "number") return null;
  if (typeof tiptap.state.doc.childCount !== "number" || typeof tiptap.state.doc.child !== "function") return null;
  return tiptap as TipTapEditorLike;
}

function needsMentionSeparator(
  prevKind: "text" | "mention" | null,
  prevText: string,
  nextKind: "text" | "mention",
  nextText: string,
): boolean {
  if (prevKind === null) return false;
  if (nextKind === "mention") {
    return prevKind === "mention" || (prevKind === "text" && WORD_CHARACTER_AT_END.test(prevText));
  }
  return prevKind === "mention" && nextKind === "text" && WORD_CHARACTER_AT_START.test(nextText);
}

/**
 * Повторяет сериализацию BB (`prompt-editor-serialization.ts`):
 * цитаты получают префикс `> `, переход из цитаты в абзац — `\n\n`,
 * остальные границы блоков и `hardBreak` — `\n`, упоминания — `serializedText`.
 */
function serializeProseMirrorNode(doc: ProseMirrorNodeLike, rootPosition: number): SerializedProseMirror {
  let text = "";
  let previousBlockWasBlockquote: boolean | null = null;
  let prevKind: "text" | "mention" | null = null;
  let prevText = "";
  const segments: OffsetSegment[] = [];
  const boundaries: BoundaryPoint[] = [];

  const appendBlockBoundary = (blockIsBlockquote: boolean) => {
    prevKind = null;
    prevText = "";
    if (previousBlockWasBlockquote !== null) {
      text += previousBlockWasBlockquote && !blockIsBlockquote ? "\n\n" : "\n";
    }
    previousBlockWasBlockquote = blockIsBlockquote;
  };

  const appendInline = (node: ProseMirrorNodeLike, nodePosition: number) => {
    if (node.type.name === "text") {
      const value = node.text ?? "";
      if (value.length === 0) return;
      if (needsMentionSeparator(prevKind, prevText, "text", value)) {
        text += " ";
      }
      const start = text.length;
      text += value;
      segments.push({
        textFrom: start,
        textTo: text.length,
        docFrom: nodePosition,
        docTo: nodePosition + node.nodeSize,
        kind: "text",
      });
      prevKind = "text";
      prevText = value;
      return;
    }

    if (node.type.name === "hardBreak") {
      const start = text.length;
      text += "\n";
      segments.push({
        textFrom: start,
        textTo: text.length,
        docFrom: nodePosition,
        docTo: nodePosition + node.nodeSize,
        kind: "hardBreak",
      });
      prevKind = null;
      prevText = "";
      return;
    }

    if (node.type.name === "mention") {
      const raw = node.attrs?.serializedText;
      const serialized = typeof raw === "string" && raw.length > 0 ? raw : "";
      if (serialized.length > 0) {
        if (needsMentionSeparator(prevKind, prevText, "mention", serialized)) {
          text += " ";
        }
        const start = text.length;
        text += serialized;
        segments.push({
          textFrom: start,
          textTo: text.length,
          docFrom: nodePosition,
          docTo: nodePosition + node.nodeSize,
          kind: "mention",
        });
        prevKind = "mention";
        prevText = serialized;
      }
      return;
    }

    appendChildren(node, nodePosition);
  };

  const appendBlockquote = (node: ProseMirrorNodeLike, nodePosition: number) => {
    const inner = serializeProseMirrorNode(node, nodePosition);
    const lines = inner.text.split("\n");
    const prefixedLines: string[] = [];
    const lineEnds: number[] = [];
    const prefixDeltas: number[] = [];
    let lineStart = 0;
    let prefixDelta = 0;
    for (const line of lines) {
      const prefixedLine = line.length > 0 ? `> ${line}` : ">";
      prefixedLines.push(prefixedLine);
      lineEnds.push(lineStart + line.length);
      prefixDelta += prefixedLine.length - line.length;
      prefixDeltas.push(prefixDelta);
      lineStart += line.length + 1;
    }

    const blockStart = text.length;
    text += prefixedLines.join("\n");

    const prefixedOffset = (offset: number): number => {
      let low = 0;
      let high = lines.length - 1;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (offset <= lineEnds[middle]!) high = middle;
        else low = middle + 1;
      }
      return blockStart + offset + prefixDeltas[low]!;
    };

    for (const segment of inner.segments) {
      segments.push({
        ...segment,
        textFrom: prefixedOffset(segment.textFrom),
        textTo: prefixedOffset(segment.textTo),
      });
    }
    for (const boundary of inner.boundaries) {
      boundaries.push({
        docPos: boundary.docPos,
        textOffset: prefixedOffset(boundary.textOffset),
      });
    }
  };

  const appendNode = (node: ProseMirrorNodeLike, nodePosition: number) => {
    if (node.type.name === "text" || node.type.name === "hardBreak" || node.type.name === "mention") {
      appendInline(node, nodePosition);
      return;
    }
    if (node.type.name === "blockquote") {
      appendBlockBoundary(true);
      appendBlockquote(node, nodePosition);
      return;
    }
    if (node.isBlock && node.type.name !== "doc") {
      appendBlockBoundary(false);
      boundaries.push({ docPos: nodePosition + 1, textOffset: text.length });
      appendChildren(node, nodePosition);
      boundaries.push({ docPos: nodePosition + node.nodeSize - 1, textOffset: text.length });
      return;
    }
    appendChildren(node, nodePosition);
  };

  const appendChildren = (node: ProseMirrorNodeLike, nodePosition: number) => {
    let childPosition = node.type.name === "doc" ? nodePosition : nodePosition + 1;
    for (let index = 0; index < node.childCount; index += 1) {
      const child = node.child(index);
      appendNode(child, childPosition);
      childPosition += child.nodeSize;
    }
  };

  appendChildren(doc, rootPosition);
  return { text, segments, boundaries };
}

function docPosToTextOffset(serialized: SerializedProseMirror, docPos: number): number {
  for (const segment of serialized.segments) {
    if (docPos >= segment.docFrom && docPos <= segment.docTo) {
      if (segment.kind === "text") {
        return clamp(segment.textFrom + (docPos - segment.docFrom), segment.textFrom, segment.textTo);
      }
      return docPos <= segment.docFrom ? segment.textFrom : segment.textTo;
    }
  }
  for (const boundary of serialized.boundaries) {
    if (boundary.docPos === docPos) return boundary.textOffset;
  }

  let bestPos = -1;
  let bestOffset = 0;
  for (const segment of serialized.segments) {
    if (segment.docTo <= docPos && segment.docTo >= bestPos) {
      bestPos = segment.docTo;
      bestOffset = segment.textTo;
    }
  }
  for (const boundary of serialized.boundaries) {
    if (boundary.docPos <= docPos && boundary.docPos >= bestPos) {
      bestPos = boundary.docPos;
      bestOffset = boundary.textOffset;
    }
  }
  return bestPos >= 0 ? bestOffset : 0;
}

function textOffsetToDocPos(serialized: SerializedProseMirror, textOffset: number): number | null {
  const clamped = clamp(textOffset, 0, serialized.text.length);
  // Сначала ищем текстовый сегмент — это гарантирует точное попадание в середину слова/строки.
  for (const segment of serialized.segments) {
    if (segment.kind === "text" && clamped >= segment.textFrom && clamped <= segment.textTo) {
      return segment.docFrom + (clamped - segment.textFrom);
    }
  }
  // Для пустых абзацев (например, под цитатой) берём последнюю границу с тем же смещением.
  let matchedBoundary: number | null = null;
  for (const boundary of serialized.boundaries) {
    if (boundary.textOffset === clamped) matchedBoundary = boundary.docPos;
  }
  if (matchedBoundary !== null) return matchedBoundary;

  for (const segment of serialized.segments) {
    if (clamped === segment.textFrom) return segment.docFrom;
    if (clamped === segment.textTo) return segment.docTo;
  }
  const lastBoundary = serialized.boundaries[serialized.boundaries.length - 1];
  const lastSegment = serialized.segments[serialized.segments.length - 1];
  if (lastBoundary && (!lastSegment || lastBoundary.docPos >= lastSegment.docTo)) {
    return lastBoundary.docPos;
  }
  return lastSegment ? lastSegment.docTo : null;
}

type DomSelectionPoint = {
  container: Node;
  offset: number;
};

function isPlaceholderBr(element: Element): boolean {
  if (element.tagName !== "BR") return false;
  if (element.classList?.contains("ProseMirror-trailingBreak")) return true;
  const parent = element.parentElement;
  if (!parent || !BLOCK_ELEMENT_TAGS.has(parent.tagName)) return false;
  // Единственный <br> внутри пустого абзаца — заполнитель contenteditable, а не перенос строки.
  return parent.childNodes.length === 1;
}

function isMentionElement(element: Element): boolean {
  return element.getAttribute("data-type") === "mention" || element.hasAttribute("data-serialized-text");
}

function serializeDomContainer(
  root: Node,
  startPoint: DomSelectionPoint | null,
  endPoint: DomSelectionPoint | null,
): { text: string; startOffset: number | null; endOffset: number | null } {
  let text = "";
  let previousBlockWasBlockquote: boolean | null = null;
  let prevKind: "text" | "mention" | null = null;
  let prevText = "";
  let startOffset: number | null = null;
  let endOffset: number | null = null;

  const captureBoundary = (node: Node, childIndex: number) => {
    if (startPoint && startPoint.container === node && startPoint.offset === childIndex && startOffset === null) {
      startOffset = text.length;
    }
    if (endPoint && endPoint.container === node && endPoint.offset === childIndex && endOffset === null) {
      endOffset = text.length;
    }
  };

  const appendBlockBoundary = (blockIsBlockquote: boolean) => {
    prevKind = null;
    prevText = "";
    if (previousBlockWasBlockquote !== null) {
      text += previousBlockWasBlockquote && !blockIsBlockquote ? "\n\n" : "\n";
    }
    previousBlockWasBlockquote = blockIsBlockquote;
  };

  const walkChildren = (parent: Node) => {
    const children = parent.childNodes;
    let hasBlockChild = false;
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i]!;
      if (child.nodeType === 1) {
        const tag = (child as Element).tagName;
        if (tag === "BLOCKQUOTE" || BLOCK_ELEMENT_TAGS.has(tag)) {
          hasBlockChild = true;
          break;
        }
      }
    }
    for (let i = 0; i < children.length; i += 1) {
      captureBoundary(parent, i);
      const child = children[i]!;
      // Пробелы форматирования HTML между блоками (<p>, <blockquote>) не являются текстом редактора.
      if (hasBlockChild && child.nodeType === 3 && /^[ \t\r\n]+$/.test(child.nodeValue ?? "")) {
        continue;
      }
      walkNode(child);
    }
    captureBoundary(parent, children.length);
  };

  const walkNode = (node: Node) => {
    if (node.nodeType === 3) {
      const value = node.nodeValue ?? "";
      if (value.length > 0 && needsMentionSeparator(prevKind, prevText, "text", value)) {
        text += " ";
      }
      const start = text.length;
      if (startPoint && startPoint.container === node && startOffset === null) {
        startOffset = start + clamp(startPoint.offset, 0, value.length);
      }
      if (endPoint && endPoint.container === node && endOffset === null) {
        endOffset = start + clamp(endPoint.offset, 0, value.length);
      }
      text += value;
      if (value.length > 0) {
        prevKind = "text";
        prevText = value;
      }
      return;
    }

    if (node.nodeType !== 1) return;
    const element = node as Element;
    const tag = element.tagName;

    if (tag === "BR") {
      if (!isPlaceholderBr(element)) {
        text += "\n";
        prevKind = null;
        prevText = "";
      }
      return;
    }

    if (isMentionElement(element)) {
      const serialized = element.getAttribute("data-serialized-text") || element.textContent || "";
      if (serialized.length > 0 && needsMentionSeparator(prevKind, prevText, "mention", serialized)) {
        text += " ";
      }
      const start = text.length;
      text += serialized;
      const end = text.length;
      if (startPoint && (startPoint.container === element || element.contains(startPoint.container)) && startOffset === null) {
        startOffset = startPoint.container === element && startPoint.offset === 0 ? start : end;
      }
      if (endPoint && (endPoint.container === element || element.contains(endPoint.container)) && endOffset === null) {
        endOffset = endPoint.container === element && endPoint.offset === 0 ? start : end;
      }
      if (serialized.length > 0) {
        prevKind = "mention";
        prevText = serialized;
      }
      return;
    }

    if (tag === "BLOCKQUOTE") {
      appendBlockBoundary(true);
      const inner = serializeDomContainer(element, startPoint, endPoint);
      const lines = inner.text.split("\n");
      const prefixedLines: string[] = [];
      const lineEnds: number[] = [];
      const prefixDeltas: number[] = [];
      let lineStart = 0;
      let prefixDelta = 0;
      for (const line of lines) {
        const prefixedLine = line.length > 0 ? `> ${line}` : ">";
        prefixedLines.push(prefixedLine);
        lineEnds.push(lineStart + line.length);
        prefixDelta += prefixedLine.length - line.length;
        prefixDeltas.push(prefixDelta);
        lineStart += line.length + 1;
      }
      const blockStart = text.length;
      text += prefixedLines.join("\n");

      const mapInner = (offset: number): number => {
        let low = 0;
        let high = lines.length - 1;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (offset <= lineEnds[middle]!) high = middle;
          else low = middle + 1;
        }
        return blockStart + offset + prefixDeltas[low]!;
      };

      if (inner.startOffset !== null && startOffset === null) {
        startOffset = mapInner(inner.startOffset);
      }
      if (inner.endOffset !== null && endOffset === null) {
        endOffset = mapInner(inner.endOffset);
      }
      return;
    }

    if (BLOCK_ELEMENT_TAGS.has(tag)) {
      appendBlockBoundary(false);
      walkChildren(element);
      return;
    }

    walkChildren(element);
  };

  walkChildren(root);
  return { text, startOffset, endOffset };
}

/**
 * Выравнивает смещение из сериализованного документа редактора с фактическим
 * `composer.draft.text` (например, сразу после вставки цитаты в BB `draft.text`
 * содержит `> цитата\n`, а TipTap сериализует ту же пару блоков как `> цитата\n\n`).
 */
export function alignOffsetToDraftText(
  serializedText: string,
  serializedOffset: number,
  draftText?: string,
): number {
  const clamped = clamp(serializedOffset, 0, serializedText.length);
  if (draftText === undefined || serializedText === draftText) {
    return draftText === undefined ? clamped : clamp(clamped, 0, draftText.length);
  }
  if (clamped <= 0) return 0;
  if (clamped >= serializedText.length) return draftText.length;

  const before = serializedText.slice(0, clamped);
  const after = serializedText.slice(clamped);
  if (draftText.startsWith(before)) return before.length;
  if (draftText.endsWith(after)) return Math.max(0, draftText.length - after.length);

  let prefix = 0;
  const maxPrefix = Math.min(serializedText.length, draftText.length);
  while (prefix < maxPrefix && serializedText[prefix] === draftText[prefix]) prefix += 1;
  if (clamped <= prefix) return clamped;

  let suffix = 0;
  while (
    suffix < serializedText.length - prefix &&
    suffix < draftText.length - prefix &&
    serializedText[serializedText.length - 1 - suffix] === draftText[draftText.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  if (clamped >= serializedText.length - suffix) {
    return draftText.length - (serializedText.length - clamped);
  }

  return clamp(clamped, 0, draftText.length);
}

function isEditorSelectionActive(editor: HTMLElement): boolean {
  if (typeof document !== "undefined") {
    const active = document.activeElement;
    if (active && (active === editor || editor.contains(active))) return true;
  }
  if (typeof window !== "undefined" && typeof window.getSelection === "function") {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && editor.contains(sel.getRangeAt(0).startContainer)) {
      return true;
    }
  }
  return false;
}

export function findComposerEditor(root?: ParentNode | null): HTMLElement | null {
  if (root) {
    if (typeof Element !== "undefined" && root instanceof Element && root.matches(COMPOSER_EDITOR_SELECTOR)) {
      return root as HTMLElement;
    }
    if (typeof root.querySelector === "function") {
      return root.querySelector<HTMLElement>(COMPOSER_EDITOR_SELECTOR);
    }
  }
  if (typeof document === "undefined" || typeof document.querySelector !== "function") return null;
  return document.querySelector<HTMLElement>(COMPOSER_EDITOR_SELECTOR);
}

export function getComposerPlainText(editor: HTMLElement): string {
  if (isTextField(editor)) {
    return editor.value;
  }
  const tiptap = getTipTapEditor(editor);
  if (tiptap) {
    return serializeProseMirrorNode(tiptap.state.doc, 0).text;
  }
  return serializeDomContainer(editor, null, null).text;
}

export function getComposerCaretRange(editor: HTMLElement, draftText?: string): ComposerCaretRange | null {
  if (isTextField(editor)) {
    if (typeof editor.selectionStart !== "number") return null;
    if (!isEditorSelectionActive(editor)) return null;
    const text = editor.value;
    const rawFrom = editor.selectionStart;
    const rawTo = typeof editor.selectionEnd === "number" ? editor.selectionEnd : rawFrom;
    const from = alignOffsetToDraftText(text, rawFrom, draftText);
    const to = alignOffsetToDraftText(text, Math.max(rawFrom, rawTo), draftText);
    return { from, to: Math.max(from, to) };
  }

  // На мобильном после Quote BB обновляет контент без фокуса, и TipTap ставит
  // внутренний selection в начало цитаты: читаем live-позицию только у активного редактора.
  if (!isEditorSelectionActive(editor)) return null;

  const tiptap = getTipTapEditor(editor);
  if (tiptap) {
    const serialized = serializeProseMirrorNode(tiptap.state.doc, 0);
    const rawFrom = docPosToTextOffset(serialized, tiptap.state.selection.from);
    const rawTo = docPosToTextOffset(serialized, tiptap.state.selection.to);
    const from = alignOffsetToDraftText(serialized.text, Math.min(rawFrom, rawTo), draftText);
    const to = alignOffsetToDraftText(serialized.text, Math.max(rawFrom, rawTo), draftText);
    return { from, to: Math.max(from, to) };
  }

  if (typeof window === "undefined" || typeof window.getSelection !== "function") return null;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!editor.contains(range.startContainer)) return null;
  const endInEditor = editor.contains(range.endContainer);
  const serialized = serializeDomContainer(
    editor,
    { container: range.startContainer, offset: range.startOffset },
    endInEditor ? { container: range.endContainer, offset: range.endOffset } : null,
  );
  if (serialized.startOffset === null) return null;
  const rawFrom = serialized.startOffset;
  const rawTo = serialized.endOffset ?? rawFrom;
  const from = alignOffsetToDraftText(serialized.text, Math.min(rawFrom, rawTo), draftText);
  const to = alignOffsetToDraftText(serialized.text, Math.max(rawFrom, rawTo), draftText);
  return { from, to: Math.max(from, to) };
}

export function getComposerCaretOffset(editor: HTMLElement, draftText?: string): number | null {
  return getComposerCaretRange(editor, draftText)?.from ?? null;
}

function findEditorForSelection(root?: ParentNode | null): HTMLElement | null {
  if (root) {
    return findComposerEditor(root);
  }
  if (typeof window !== "undefined" && typeof window.getSelection === "function") {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const node = sel.getRangeAt(0).startContainer;
      const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
      const matched = el?.closest?.<HTMLElement>(COMPOSER_EDITOR_SELECTOR) ?? null;
      if (matched) return matched;
    }
  }
  if (typeof document !== "undefined" && document.activeElement instanceof Element) {
    const matched = document.activeElement.closest<HTMLElement>(COMPOSER_EDITOR_SELECTOR);
    if (matched) return matched;
  }
  return findComposerEditor();
}

export function rememberComposerCaretFromDocument(root?: ParentNode | null): void {
  const editor = findEditorForSelection(root);
  if (!editor) return;
  const text = getComposerPlainText(editor);
  const range = getComposerCaretRange(editor, text);
  if (!range) return;
  rememberEditorCaret(editor, range, text);
}

export function resolveComposerSelection(
  draftText: string,
  options?: { editor?: HTMLElement | null; fallback?: ComposerCaretRange | null },
): ResolvedComposerSelection {
  const editor = options?.editor !== undefined ? options.editor : findComposerEditor();
  if (editor) {
    const live = getComposerCaretRange(editor, draftText);
    if (live) {
      return { from: live.from, to: live.to, explicit: true };
    }
    const remembered = rememberedByEditor.get(editor);
    if (remembered) {
      const currentText = getComposerPlainText(editor);
      if (remembered.text === draftText || remembered.text === currentText) {
        const from = alignOffsetToDraftText(remembered.text, remembered.range.from, draftText);
        const to = alignOffsetToDraftText(remembered.text, remembered.range.to, draftText);
        return { from, to: Math.max(from, to), explicit: true };
      }
    }
    if (options?.fallback) {
      const from = clamp(options.fallback.from, 0, draftText.length);
      const to = clamp(options.fallback.to, from, draftText.length);
      return { from, to, explicit: true };
    }
    return { from: draftText.length, to: draftText.length, explicit: false };
  }

  if (options?.fallback) {
    const from = clamp(options.fallback.from, 0, draftText.length);
    const to = clamp(options.fallback.to, from, draftText.length);
    return { from, to, explicit: true };
  }

  if (rememberedCaret !== null) {
    const pos = clamp(rememberedCaret, 0, draftText.length);
    return { from: pos, to: pos, explicit: true };
  }
  return { from: draftText.length, to: draftText.length, explicit: false };
}

export function resolveComposerInsertOffset(existingLength: number, editor?: HTMLElement | null): number {
  const targetEditor = editor !== undefined ? editor : findComposerEditor();
  const live = targetEditor ? getComposerCaretOffset(targetEditor) : null;
  if (live !== null) return clamp(live, 0, existingLength);
  if (targetEditor) {
    const remembered = rememberedByEditor.get(targetEditor);
    if (remembered && remembered.text === getComposerPlainText(targetEditor)) {
      return clamp(remembered.range.from, 0, existingLength);
    }
    return existingLength;
  }
  if (rememberedCaret !== null) return clamp(rememberedCaret, 0, existingLength);
  return existingLength;
}

/**
 * Ставит каретку в редакторе после вставки через `composer.replace`, не воруя фокус
 * (на мобильном не поднимает экранную клавиатуру).
 */
export function restoreComposerCaretInEditor(editor: HTMLElement, draftText: string, textOffset: number): void {
  const clamped = clamp(textOffset, 0, draftText.length);
  rememberEditorCaret(editor, { from: clamped, to: clamped }, draftText);

  if (isTextField(editor)) {
    if (typeof document !== "undefined" && document.activeElement === editor) {
      const pos = clamp(clamped, 0, editor.value.length);
      editor.setSelectionRange(pos, pos);
    }
    return;
  }

  const applyTipTap = (): boolean => {
    const tiptap = getTipTapEditor(editor);
    if (!tiptap || typeof tiptap.commands?.setTextSelection !== "function") return false;
    const serialized = serializeProseMirrorNode(tiptap.state.doc, 0);
    // Дожидаемся, пока TipTap перерисует документ после composer.replace.
    if (serialized.text !== draftText && serialized.text.replace(/\n\n/g, "\n") !== draftText.replace(/\n\n/g, "\n")) {
      return false;
    }
    const targetOffset = alignOffsetToDraftText(draftText, clamped, serialized.text);
    const docPos = textOffsetToDocPos(serialized, targetOffset);
    if (docPos === null) return false;
    tiptap.commands.setTextSelection(docPos);
    return true;
  };

  if (applyTipTap()) return;
  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    window.requestAnimationFrame(() => {
      applyTipTap();
    });
  }
}

export function setComposerCaretOffset(editor: HTMLElement, offset: number): void {
  const clamped = Math.max(0, offset);
  if (isTextField(editor)) {
    editor.focus();
    const pos = Math.min(clamped, editor.value.length);
    editor.setSelectionRange(pos, pos);
    return;
  }

  const tiptap = getTipTapEditor(editor);
  if (tiptap && typeof tiptap.commands?.setTextSelection === "function") {
    editor.focus();
    const serialized = serializeProseMirrorNode(tiptap.state.doc, 0);
    const docPos = textOffsetToDocPos(serialized, clamped);
    if (docPos !== null) {
      tiptap.commands.setTextSelection(docPos);
      return;
    }
  }

  editor.focus();
  const sel = window.getSelection();
  if (!sel) return;

  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  let remaining = clamped;
  let lastText: Text | null = null;
  let node: Node | null = walker.nextNode();
  while (node) {
    lastText = node as Text;
    const len = lastText.length;
    if (remaining <= len) {
      const range = document.createRange();
      range.setStart(lastText, remaining);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
      return;
    }
    remaining -= len;
    node = walker.nextNode();
  }

  const range = document.createRange();
  if (lastText) {
    range.setStart(lastText, lastText.length);
    range.collapse(true);
  } else {
    range.selectNodeContents(editor);
    range.collapse(true);
  }
  sel.removeAllRanges();
  sel.addRange(range);
}

export function insertTranscriptAtCaret(editor: HTMLElement, transcript: string, offset: number): {
  text: string;
  piece: string;
} {
  const existing = getComposerPlainText(editor);
  const planned = insertIntoDraftText(existing, transcript, offset);
  if (!planned.piece) {
    return { text: existing, piece: "" };
  }

  setComposerCaretOffset(editor, planned.offset);
  let applied = false;
  try {
    applied = typeof document.execCommand === "function" && document.execCommand("insertText", false, planned.piece);
  } catch {}
  if (!applied && isTextField(editor)) {
    editor.value = planned.text;
    editor.setSelectionRange(planned.caretAfter, planned.caretAfter);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  }

  rememberEditorCaret(editor, { from: planned.caretAfter, to: planned.caretAfter }, planned.text);
  return { text: planned.text, piece: planned.piece };
}
