import type { PluginComposerApi, ComposerDraftSnapshot } from "@get-bb/plugin-sdk/app";
import {
  findComposerEditor,
  insertIntoDraftText,
  resolveComposerSelection,
  restoreComposerCaretInEditor,
  type ComposerCaretRange,
} from "./composer-insert.ts";
import { manualImprovement, improvementScope } from "./manual-improvement.ts";

export type ComposerDestination = {
  composer: PluginComposerApi;
  key: string;
  scopeKey?: string;
  selection: string;
  draft: string;
  route: string;
  /** Позиция курсора на момент старта записи — используется, если редактор ушёл с экрана. */
  initialCaret?: ComposerCaretRange | null;
};

export const currentComposerRoute = () => window.location.pathname + (window.location.search ?? "") + (window.location.hash ?? "");
const draftSignature = (draft: ComposerDraftSnapshot) => JSON.stringify([draft.text, draft.mentions, draft.attachments]);

export function findEditorForComposerKey(composerKey: string): HTMLElement | null {
  const root = manualImprovement.getRootForComposer(composerKey);
  if (root) return findComposerEditor(root);
  if (manualImprovement.getComposers().length > 1) return null;
  if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
    if (document.querySelectorAll("[data-promptbox]").length > 1) return null;
  }
  return findComposerEditor();
}

export function captureDestinationFromComposer(composer: PluginComposerApi): ComposerDestination {
  const editor = findEditorForComposerKey(composer.key);
  const resolved = editor ? resolveComposerSelection(composer.draft.text, { editor }) : null;
  return {
    composer,
    key: composer.key,
    scopeKey: improvementScope(composer.scope),
    selection: JSON.stringify(composer.selection),
    draft: draftSignature(composer.draft),
    route: currentComposerRoute(),
    initialCaret: resolved?.explicit ? { from: resolved.from, to: resolved.to } : null,
  };
}

export function captureComposerDestination(target: { kind: string; threadId?: string }): ComposerDestination | null {
  const candidates = manualImprovement.getComposers().filter((composer) => target.kind === "thread"
    ? composer.scope.kind === "thread" && composer.scope.threadId === target.threadId
    : composer.scope.kind === "new-thread");
  if (candidates.length !== 1) return null;
  return captureDestinationFromComposer(candidates[0]!);
}

/** Insert through the captured handle; submit only its unchanged, visible draft. */
export async function deliverToComposer(
  destination: ComposerDestination,
  text: string,
  rawText: string,
  options: {
    offset?: number | null;
    endOffset?: number | null;
    explicitOffset?: boolean;
    editor?: HTMLElement | null;
    track: boolean;
    autoSend: boolean;
    isCurrent: () => boolean;
    canAutoSend?: () => boolean;
    timeoutMs?: number;
  },
): Promise<boolean> {
  const { composer, key, selection, route } = destination;
  const resolveLiveComposer = (): PluginComposerApi => {
    const byKey = manualImprovement.getComposerByKey(key);
    if (byKey) return byKey;
    if (destination.scopeKey && destination.scopeKey !== "unsupported") {
      const byScope = manualImprovement.getComposerForScope(destination.scopeKey);
      if (byScope && byScope.key === key) return byScope;
    }
    return composer;
  };
  const selectionUnchanged = () => JSON.stringify(resolveLiveComposer().selection) === selection;
  // Для нового треда смена проекта в selection меняет сам адресат — блокируем вставку.
  // Для существующего треда адресат жёстко зафиксирован ключом; обновление метаданных
  // selection при возврате фокуса окна отменяет только автоотправку, но не теряет текст.
  const current = () => {
    const live = resolveLiveComposer();
    if (!options.isCurrent() || live.key !== key) return false;
    return live.scope.kind === "new-thread" ? selectionUnchanged() : true;
  };
  if (!current()) return false;
  const liveAtStart = resolveLiveComposer();
  const before = liveAtStart.draft;
  const fromOffset = options.offset ?? before.text.length;
  const toOffset = options.endOffset ?? fromOffset;
  const explicit = options.explicitOffset ?? (options.offset !== undefined && options.offset !== null);
  const planned = insertIntoDraftText(before.text, text, fromOffset, toOffset, { explicit });
  const splitsMention = before.mentions.some(
    (item) => (item.from < planned.offset && item.to > planned.offset)
      || (item.from < planned.endOffset && item.to > planned.endOffset),
  );
  if (!planned.piece || splitsMention) return false;
  const delta = planned.piece.length - (planned.endOffset - planned.offset);
  const expected = {
    text: planned.text,
    mentions: before.mentions.flatMap((item) => {
      if (item.to <= planned.offset) return [item];
      if (item.from >= planned.endOffset) return [{ ...item, from: item.from + delta, to: item.to + delta }];
      return [];
    }),
    attachments: before.attachments,
  };
  const initialSignature = draftSignature(before);
  const expectedSignature = draftSignature(expected);
  manualImprovement.clear(key);
  liveAtStart.replace((draft) => current() && draftSignature(draft) === initialSignature ? expected : draft);
  const deadline = Date.now() + (options.timeoutMs ?? 1500);
  while (current() && draftSignature(resolveLiveComposer().draft) === initialSignature && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const liveAfter = resolveLiveComposer();
  if (!current() || draftSignature(liveAfter.draft) !== expectedSignature) return false;
  const shouldAutoSend = options.autoSend && initialSignature === destination.draft && selectionUnchanged();
  if (!shouldAutoSend) {
    const editor = options.editor ?? (currentComposerRoute() === route ? findEditorForComposerKey(key) : null);
    if (editor) {
      restoreComposerCaretInEditor(editor, expected.text, planned.caretAfter);
    }
  }
  if (options.track) {
    manualImprovement.remember(
      improvementScope(liveAfter.scope),
      planned.text,
      planned.contentFrom,
      planned.contentFrom + text.trim().length,
      rawText,
    );
    manualImprovement.adopt(liveAfter);
  }
  if (!shouldAutoSend) return true;
  while (current() && selectionUnchanged() && options.canAutoSend?.() !== false && currentComposerRoute() === route && draftSignature(resolveLiveComposer().draft) === expectedSignature) {
    const liveSubmit = manualImprovement.getComposerByKey(key);
    if (!liveSubmit) return true;
    if (!liveSubmit.isSubmitting && !liveSubmit.isSubmittingBlocked) {
      try {
        await liveSubmit.submit();
      } catch {
        // BB reports submission errors and restores its draft. The transcript was already inserted.
      }
      return true;
    }
    if (Date.now() >= deadline) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return true;
}
