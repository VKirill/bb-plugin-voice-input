// Управление диктовкой через удержание Space в редакторе чата и клавиши Enter / Escape
// во время записи и распознавания.
//
// 1. Удержание Space >= 300 мс в поле ввода запускает запись, отпускание — распознавание
//    в черновик. Короткое нажатие или быстрый слепой набор (Space + следующая буква до
//    отпускания Space) вставляет обычный пробел без потери порядка символов.
// 2. Enter при зажатом Space останавливает запись, распознаёт и принудительно отправляет.
// 3. Enter во время обычной записи завершает запись в черновик; Enter во время
//    распознавания (при включённой настройке) вооружает автоотправку по готовности текста.
// 4. Escape отменяет активную запись или распознавание и снимает вооружённую отправку.

export const SPACE_HOLD_MS = 300;
export const COMPOSER_ROOT_SELECTOR = "[data-app-composer], [data-promptbox]";
export const EDITOR_FIELD_SELECTOR = '[contenteditable="true"], textarea';
export const OVERLAY_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-promptbox-typeahead-menu]';

export type SpaceFinish = "draft" | "send" | "cancel";

const FINISH_RANK: Record<SpaceFinish, number> = {
  draft: 0,
  send: 1,
  cancel: 2,
};

export interface SpaceDictationHost {
  doc: Document;
  win: Window;
  holdSpaceEnabled: () => boolean;
  sendOnEnterDuringTranscription: () => boolean;
  getSessionState: () => "idle" | "recording" | "transcribing" | "error";
  startRecording: (root: HTMLElement) => Promise<boolean>;
  stopRecording: (options?: { forceSend?: boolean }) => Promise<void> | void;
  requestSendAfterTranscription: () => boolean;
  cancelRecording: () => void;
  insertSpace: (root: HTMLElement) => void;
  focusComposer: (root: HTMLElement) => void;
  holdDelayMs?: number;
}

export interface SpaceDictationController {
  isHolding: () => boolean;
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

export function mountSpaceAndEnterDictation(host: SpaceDictationHost): SpaceDictationController {
  const { doc, win } = host;
  const delayMs = host.holdDelayMs ?? SPACE_HOLD_MS;

  let swallowedEnter = false;
  let swallowSpaceUp = false;
  let hold: {
    root: HTMLElement;
    started: boolean;
    starting: boolean;
    released: boolean;
    finish: SpaceFinish;
  } | null = null;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  let refocusRoot: HTMLElement | null = null;

  const clearHoldTimer = () => {
    if (holdTimer !== undefined) {
      clearTimeout(holdTimer);
      holdTimer = undefined;
    }
  };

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

  const flushTap = () => {
    if (!hold || hold.started || hold.starting) return;
    const root = hold.root;
    hold = null;
    clearHoldTimer();
    if (root.isConnected) {
      host.insertSpace(root);
    }
  };

  const settleHold = () => {
    if (!hold) return;
    if (!hold.root.isConnected) {
      hold = null;
      clearHoldTimer();
      return;
    }
    if (hold.starting || !hold.started || !hold.released) return;
    const finish = hold.finish;
    hold = null;
    if (finish === "cancel") {
      host.cancelRecording();
    } else {
      void host.stopRecording({ forceSend: finish === "send" });
    }
  };

  const releaseHold = (finish: SpaceFinish) => {
    clearHoldTimer();
    if (!hold) return;
    if (!hold.started && !hold.starting) {
      hold = null;
      return;
    }
    hold.released = true;
    if (FINISH_RANK[finish] > FINISH_RANK[hold.finish]) {
      hold.finish = finish;
    }
    settleHold();
  };

  const settleRefocus = () => {
    const root = refocusRoot;
    if (!root) return;
    if (!root.isConnected) {
      refocusRoot = null;
      return;
    }
    const state = host.getSessionState();
    if (hold?.root === root || state === "recording" || state === "transcribing") return;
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

  const findComposerRoot = (element: Element | null): HTMLElement | null => {
    if (!element || typeof element.closest !== "function") return null;
    return (
      element.closest<HTMLElement>("[data-app-composer]") ??
      element.closest<HTMLElement>("[data-promptbox]")
    );
  };

  const resolveActiveRoot = (event: KeyboardEvent): HTMLElement | null => {
    const target = event.target && typeof (event.target as Element).closest === "function"
      ? (event.target as Element)
      : null;
    const direct = findComposerRoot(target);
    if (direct) return direct;
    if (target?.closest?.("#bb-voice-active-bar")) {
      return doc.querySelector<HTMLElement>("[data-app-composer]") ?? doc.querySelector<HTMLElement>(COMPOSER_ROOT_SELECTOR);
    }
    if (target !== doc.body && target !== doc.documentElement && target !== null) {
      return null;
    }
    const appRoots = Array.from(doc.querySelectorAll<HTMLElement>("[data-app-composer]")).filter((el) =>
      isElementVisible(el, win),
    );
    if (appRoots.length > 0) return appRoots[0]!;
    const candidates = Array.from(doc.querySelectorAll<HTMLElement>(COMPOSER_ROOT_SELECTOR)).filter((el) =>
      isElementVisible(el, win),
    );
    return candidates[0] ?? null;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (doc.documentElement?.dataset?.bbVoiceHotkeyCapture === "1") return;
    if (event.isComposing || event.keyCode === 229) return;

    if (event.key === "Enter" && swallowedEnter) {
      consume(event);
      return;
    }

    if (hold && event.key === "Escape") {
      consume(event);
      releaseHold("cancel");
      settleRefocus();
      return;
    }

    if (hold && (hold.started || hold.starting) && event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      consume(event);
      swallowedEnter = true;
      refocusRoot = hold.root;
      releaseHold("send");
      return;
    }

    if (event.key === " " && swallowSpaceUp) {
      consume(event);
      return;
    }

    // Rollover при быстром наборе: Space ещё нажат (< 300 мс), но уже нажата следующая буква.
    if (hold && !hold.started && !hold.starting && event.key !== " ") {
      flushTap();
    }

    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || blockedByOverlay()) {
      return;
    }

    const sessionState = host.getSessionState();

    if (event.key === " " && !event.repeat && !hold && host.holdSpaceEnabled() && sessionState === "idle") {
      const target = event.target && typeof (event.target as Element).closest === "function"
        ? (event.target as Element)
        : null;
      const editor = target?.closest<HTMLElement>(EDITOR_FIELD_SELECTOR) ?? null;
      const root = findComposerRoot(editor);
      if (!root || !isElementVisible(root, win)) return;

      consume(event);
      swallowSpaceUp = true;
      const currentHold = {
        root,
        started: false,
        starting: false,
        released: false,
        finish: "draft" as SpaceFinish,
      };
      hold = currentHold;
      holdTimer = setTimeout(() => {
        holdTimer = undefined;
        if (hold !== currentHold) return;
        if (!isElementVisible(root, win) || blockedByOverlay() || host.getSessionState() !== "idle") {
          flushTap();
          return;
        }
        currentHold.starting = true;
        refocusRoot = root;
        void host.startRecording(root).then((started) => {
          if (hold !== currentHold) return;
          currentHold.starting = false;
          if (!started) {
            hold = null;
            settleRefocus();
            return;
          }
          currentHold.started = true;
          settleHold();
        });
      }, delayMs);
      return;
    }

    if (event.key !== "Enter" && event.key !== "Escape") return;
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

    // Enter во время активной записи или распознавания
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
      // Всегда блокируем отправку неготового черновика, пока идёт распознавание.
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
    if (event.key === " " && swallowSpaceUp) {
      consume(event);
      swallowSpaceUp = false;
      if (hold && (hold.started || hold.starting)) {
        releaseHold("draft");
      } else {
        flushTap();
      }
    }
  };

  const interrupt = () => {
    if (hold && (hold.started || hold.starting)) {
      refocusRoot = hold.root;
    }
    releaseHold("draft");
  };

  const onBlur = () => {
    swallowedEnter = false;
    swallowSpaceUp = false;
    if (hold && !hold.started && !hold.starting) {
      hold = null;
      clearHoldTimer();
      return;
    }
    interrupt();
  };

  const onPointerDown = () => {
    if (!hold) {
      refocusRoot = null;
    } else if (!hold.started && !hold.starting) {
      flushTap();
    } else {
      interrupt();
    }
  };

  const onVisibilityChange = () => {
    if (doc.hidden) onBlur();
  };

  win.addEventListener("keydown", onKeyDown, true);
  win.addEventListener("keyup", onKeyUp, true);
  doc.addEventListener("pointerdown", onPointerDown, true);
  doc.addEventListener("visibilitychange", onVisibilityChange);
  win.addEventListener("blur", onBlur);

  return {
    isHolding: () => Boolean(hold && !hold.released && (hold.started || hold.starting)),
    notifySessionStateChanged: () => {
      settleHold();
      settleRefocus();
    },
    dispose: () => {
      releaseHold("cancel");
      hold = null;
      refocusRoot = null;
      clearHoldTimer();
      win.removeEventListener("keydown", onKeyDown, true);
      win.removeEventListener("keyup", onKeyUp, true);
      doc.removeEventListener("pointerdown", onPointerDown, true);
      doc.removeEventListener("visibilitychange", onVisibilityChange);
      win.removeEventListener("blur", onBlur);
    },
  };
}
