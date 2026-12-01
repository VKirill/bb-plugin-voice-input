// Клавиатурное управление (Enter / Escape) во время активной записи и распознавания.

export const COMPOSER_ROOT_SELECTOR = "[data-app-composer], [data-promptbox]";
export const OVERLAY_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-promptbox-typeahead-menu]';

export interface ActiveSessionKeysHost {
  doc: Document;
  win: Window;
  sendOnEnterDuringTranscription: () => boolean;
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

  const consume = (event: KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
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
    if (lastActiveRoot && isElementVisible(lastActiveRoot, win)) {
      return lastActiveRoot;
    }
    const appRoots = Array.from(doc.querySelectorAll<HTMLElement>("[data-app-composer]")).filter((el) =>
      isElementVisible(el, win),
    );
    if (appRoots.length > 0) return appRoots[0]!;
    const promptBoxes = Array.from(doc.querySelectorAll<HTMLElement>("[data-promptbox]")).filter((el) =>
      isElementVisible(el, win),
    );
    return promptBoxes[0] ?? null;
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
    const direct = findComposerRoot(target);
    if (direct) return direct;
    if (target?.closest?.("#bb-voice-active-bar")) {
      return resolveUnfocusedComposerRoot() ?? doc.querySelector<HTMLElement>(COMPOSER_ROOT_SELECTOR);
    }
    if (!isTextEntryElement(target)) {
      return resolveUnfocusedComposerRoot();
    }
    return null;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (doc.documentElement?.dataset?.bbVoiceHotkeyCapture === "1") return;
    if (event.isComposing || event.keyCode === 229) return;

    if (event.key === "Enter" && swallowedEnter) {
      consume(event);
      return;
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
      if (!event.repeat && host.sendOnEnterDuringTranscription()) {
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
