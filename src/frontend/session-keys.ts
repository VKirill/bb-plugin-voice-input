// Клавиатурное управление (Enter / Escape) во время активной записи и распознавания.
// Работает только при включённой настройке и только в поле ввода композера
// текущей сессии или без фокуса (body): кнопки, ссылки и чужие поля не трогаем.

import { COMPOSER_EDITOR_SELECTOR } from "./composer-insert.ts";

export const OVERLAY_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-promptbox-typeahead-menu]';

export interface ActiveSessionKeysHost {
  doc: Document;
  win: Window;
  sendOnEnterDuringTranscription: () => boolean;
  /** Корень привязан к SDK-композеру (не редактор очереди или правки сообщения). */
  isBoundComposer: (root: HTMLElement) => boolean;
  /** Корень принадлежит текущей сессии диктовки; без фокуса — ещё и открытому треду. */
  isSessionComposer: (root: HTMLElement, unfocused: boolean) => boolean;
  getSessionState: () => "idle" | "recording" | "transcribing" | "error";
  stopRecording: (options?: { forceSend?: boolean }) => Promise<void> | void;
  requestSendAfterTranscription: () => boolean;
  cancelRecording: () => void;
  focusComposer: (root: HTMLElement) => void;
}

export interface ActiveSessionKeysController {
  notifySessionStateChanged: () => void;
  dispose: () => void;
}

export function isElementVisible(element: HTMLElement, win: Window): boolean {
  if (!element.isConnected) return false;
  if (typeof element.getClientRects === "function" && element.getClientRects().length === 0) {
    return false;
  }
  return win.getComputedStyle?.(element)?.visibility !== "hidden";
}

function isTextEntryElement(element: Element | null): boolean {
  return Boolean(element?.closest?.('input, textarea, select, [contenteditable="true"]'));
}

export function mountActiveSessionKeys(host: ActiveSessionKeysHost): ActiveSessionKeysController {
  const { doc, win } = host;

  let swallowedEnter = false;
  let lastActiveRoot: HTMLElement | null = null;
  let refocusRoot: HTMLElement | null = null;

  // Без stopImmediatePropagation: соседние слушатели окна (прерывание PTT-клавиши)
  // продолжают видеть Enter/Escape, а до композера событие не доходит.
  const consume = (event: KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };

  const blockedByOverlay = (): boolean => {
    const nodes = doc.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR);
    for (let i = 0; i < nodes.length; i += 1) {
      if (isElementVisible(nodes[i]!, win)) return true;
    }
    return false;
  };

  const findComposerRoot = (element: Element | null): HTMLElement | null => {
    if (!element || typeof element.closest !== "function") return null;
    return (
      element.closest<HTMLElement>("[data-app-composer]") ??
      element.closest<HTMLElement>("[data-promptbox]")
    );
  };

  const resolveUnfocusedComposerRoot = (): HTMLElement | null => {
    // Без фокуса действуем, только если на экране ровно один привязанный композер,
    // это композер сессии в открытом треде и последним использовался не другой композер.
    const bound = Array.from(doc.querySelectorAll<HTMLElement>("[data-app-composer]")).filter((el) =>
      isElementVisible(el, win) && host.isBoundComposer(el),
    );
    if (bound.length !== 1) return null;
    const root = bound[0]!;
    if (lastActiveRoot && lastActiveRoot !== root && isElementVisible(lastActiveRoot, win)) return null;
    return host.isSessionComposer(root, true) ? root : null;
  };

  const settleRefocus = () => {
    const root = refocusRoot;
    if (!root) return;
    if (!root.isConnected) {
      refocusRoot = null;
      return;
    }
    const state = host.getSessionState();
    if (state === "recording" || state === "transcribing") return;
    if (isTextEntryElement(doc.activeElement)) {
      refocusRoot = null;
      return;
    }
    setTimeout(() => {
      const latestState = host.getSessionState();
      if (
        refocusRoot !== root ||
        !root.isConnected ||
        latestState === "recording" ||
        latestState === "transcribing" ||
        isTextEntryElement(doc.activeElement)
      ) {
        return;
      }
      refocusRoot = null;
      host.focusComposer(root);
    }, 0);
  };

  const resolveActiveRoot = (event: KeyboardEvent): HTMLElement | null => {
    const target = event.target && typeof (event.target as Element).closest === "function"
      ? (event.target as Element)
      : null;
    // Без фокуса: событие приходит на body/html.
    if (!target || target === doc.body || target === doc.documentElement) {
      return resolveUnfocusedComposerRoot();
    }
    // Иначе только поле ввода композера текущей сессии; кнопки, ссылки,
    // плашка записи и чужие поля сохраняют своё поведение.
    const editor = target.closest<HTMLElement>(COMPOSER_EDITOR_SELECTOR);
    const root = findComposerRoot(editor);
    return root && host.isSessionComposer(root, false) ? root : null;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!host.sendOnEnterDuringTranscription()) return;
    if (doc.documentElement?.dataset?.bbVoiceHotkeyCapture === "1") return;
    if (event.isComposing || event.keyCode === 229) return;

    if (event.key === "Enter" && swallowedEnter) {
      // Глотаем только автоповтор той же нажатой клавиши: новое нажатие
      // (в том числе после потерянного keyup) обрабатывается как обычно.
      if (event.repeat) {
        consume(event);
        return;
      }
      swallowedEnter = false;
    }

    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || blockedByOverlay()) {
      return;
    }

    if (event.key !== "Enter" && event.key !== "Escape") return;
    const sessionState = host.getSessionState();
    if (sessionState !== "recording" && sessionState !== "transcribing") return;

    const root = resolveActiveRoot(event);
    if (!root) return;

    if (event.key === "Escape") {
      consume(event);
      if (!event.repeat) {
        refocusRoot = root;
        host.cancelRecording();
        settleRefocus();
      }
      return;
    }

    if (sessionState === "recording") {
      consume(event);
      swallowedEnter = true;
      if (!event.repeat) {
        refocusRoot = root;
        void host.stopRecording({ forceSend: false });
      }
      return;
    }

    if (sessionState === "transcribing") {
      // Блокируем преждевременную отправку черновика, пока распознавание ещё в пути.
      consume(event);
      swallowedEnter = true;
      if (!event.repeat) {
        host.requestSendAfterTranscription();
      }
    }
  };

  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key === "Enter") {
      swallowedEnter = false;
    }
  };

  const onBlur = () => {
    swallowedEnter = false;
  };

  const onFocusIn = (event: Event) => {
    const target = event.target && typeof (event.target as Element).closest === "function"
      ? (event.target as Element)
      : null;
    const root = findComposerRoot(target);
    if (root) lastActiveRoot = root;
  };

  const onPointerDown = (event: Event) => {
    const target = event.target && typeof (event.target as Element).closest === "function"
      ? (event.target as Element)
      : null;
    const root = findComposerRoot(target);
    if (root) lastActiveRoot = root;
    refocusRoot = null;
  };

  win.addEventListener("keydown", onKeyDown, true);
  win.addEventListener("keyup", onKeyUp, true);
  doc.addEventListener("focusin", onFocusIn, true);
  doc.addEventListener("pointerdown", onPointerDown, true);
  win.addEventListener("blur", onBlur);

  return {
    notifySessionStateChanged: () => {
      settleRefocus();
    },
    dispose: () => {
      refocusRoot = null;
      lastActiveRoot = null;
      win.removeEventListener("keydown", onKeyDown, true);
      win.removeEventListener("keyup", onKeyUp, true);
      doc.removeEventListener("focusin", onFocusIn, true);
      doc.removeEventListener("pointerdown", onPointerDown, true);
      win.removeEventListener("blur", onBlur);
    },
  };
}
