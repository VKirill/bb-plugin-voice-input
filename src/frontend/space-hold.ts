// Управление диктовкой через удержание Space (в поле ввода и вне фокуса в чате).

import { COMPOSER_EDITOR_SELECTOR } from "./composer-insert.ts";

export const SPACE_HOLD_MS = 300;
export const COMPOSER_ROOT_SELECTOR = "[data-app-composer], [data-promptbox]";
// Пробел на этих элементах — их собственное действие (клик, раскрытие, прокрутка, ввод).
export const INTERACTIVE_SELECTOR = [
  "input", "textarea", "select", "button", "a[href]", "summary", "audio", "video", "label",
  '[contenteditable="true"]', ".xterm", "[data-terminal]",
  ...["button", "link", "checkbox", "switch", "radio", "tab", "combobox", "listbox", "slider", "spinbutton",
    "tree", "treeitem", "option", "menuitem", "menuitemcheckbox", "menuitemradio", "textbox", "searchbox", "gridcell"]
    .map((role) => `[role="${role}"]`),
].join(", ");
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
  holdSpaceAnywhere?: () => boolean;
  spaceEnterSend?: () => boolean;
  /**
   * Можно ли диктовать в этот корень композера: он привязан к SDK-композеру,
   * а без фокуса (`unfocused`) ещё и относится к открытому треду.
   */
  canDictateInto: (root: HTMLElement, unfocused: boolean) => boolean;
  getSessionState: () => "idle" | "recording" | "transcribing" | "error";
  startRecording: (root: HTMLElement) => Promise<boolean>;
  stopRecording: (options?: { forceSend?: boolean }) => Promise<void> | void;
  cancelRecording: () => void;
  insertSpace: (root: HTMLElement) => void;
  focusComposer: (root: HTMLElement) => void;
  holdDelayMs?: number | (() => number);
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

// Физическая клавиша: с Option/Shift `key` бывает U+00A0, а `code` остаётся "Space".
const isSpaceKey = (event: KeyboardEvent) => event.code === "Space" || event.key === " ";

export function mountSpaceHoldDictation(host: SpaceDictationHost): SpaceDictationController {
  const { doc, win } = host;
  const resolveDelayMs = (): number => {
    const raw = typeof host.holdDelayMs === "function" ? host.holdDelayMs() : host.holdDelayMs;
    return typeof raw === "number" && Number.isFinite(raw) && raw >= 10 ? raw : SPACE_HOLD_MS;
  };

  let swallowedEnter = false;
  let swallowSpaceUp = false;
  let lastActiveRoot: HTMLElement | null = null;
  let hold: {
    root: HTMLElement;
    inEditor: boolean;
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

  const findComposerRoot = (element: Element | null): HTMLElement | null => {
    if (!element || typeof element.closest !== "function") return null;
    return (
      element.closest<HTMLElement>("[data-app-composer]") ??
      element.closest<HTMLElement>("[data-promptbox]")
    );
  };

  const resolveUnfocusedComposerRoot = (): HTMLElement | null => {
    // Без фокуса пишем, только если на экране ровно один привязанный композер,
    // он относится к открытому треду и последним человек работал не в другом композере.
    // Иначе (сплит, соседний чат) цель неоднозначна — ничего не делаем.
    const bound = Array.from(doc.querySelectorAll<HTMLElement>("[data-app-composer]")).filter((el) =>
      isElementVisible(el, win) && host.canDictateInto(el, false),
    );
    if (bound.length !== 1) return null;
    const root = bound[0]!;
    if (lastActiveRoot && lastActiveRoot !== root && isElementVisible(lastActiveRoot, win)) return null;
    return host.canDictateInto(root, true) ? root : null;
  };

  const flushTap = () => {
    if (!hold || hold.started || hold.starting) return;
    const { root, inEditor } = hold;
    hold = null;
    clearHoldTimer();
    // Вне поля ввода короткий тап никогда не засоряет черновик пробелом.
    if (inEditor && root.isConnected) {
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

  const interrupt = () => {
    if (hold && (hold.started || hold.starting)) {
      refocusRoot = hold.root;
    }
    releaseHold("draft");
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

  const onKeyDown = (event: KeyboardEvent) => {
    if (doc.documentElement?.dataset?.bbVoiceHotkeyCapture === "1") return;
    if (event.isComposing || event.keyCode === 229) return;

    if (event.key === "Enter" && swallowedEnter) {
      // Только автоповтор: новое нажатие после потерянного keyup проходит как обычно.
      if (event.repeat) {
        consume(event);
        return;
      }
      swallowedEnter = false;
    }

    if (hold && event.key === "Escape") {
      consume(event);
      releaseHold("cancel");
      settleRefocus();
      return;
    }

    if (
      hold &&
      (hold.started || hold.starting) &&
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      consume(event);
      swallowedEnter = true;
      refocusRoot = hold.root;
      const enterSend = host.spaceEnterSend?.() ?? true;
      releaseHold(enterSend ? "send" : "draft");
      return;
    }

    if (isSpaceKey(event) && swallowSpaceUp) {
      // Автоповтор удерживаемого Пробела глотаем всегда.
      if (event.repeat) {
        consume(event);
        return;
      }
      // Новое нажатие при незакрытом удержании: keyup потерялся — завершаем запись
      // и ждём keyup уже этого нажатия.
      if (hold && (hold.started || hold.starting)) {
        consume(event);
        interrupt();
        return;
      }
      // Иначе keyup прошлого тапа потерялся: нажатие обрабатываем как обычное.
      swallowSpaceUp = false;
      flushTap();
    }

    // Rollover при быстром наборе: Space ещё нажат (< delayMs), но уже нажата следующая клавиша.
    if (hold && !hold.started && !hold.starting && !isSpaceKey(event)) {
      flushTap();
    }

    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || blockedByOverlay()) {
      return;
    }

    if (!isSpaceKey(event) || event.repeat || hold || !host.holdSpaceEnabled() || host.getSessionState() !== "idle") {
      return;
    }

    const target = event.target && typeof (event.target as Element).closest === "function"
      ? (event.target as Element)
      : null;
    // Только поле ввода внутри [data-promptbox]: другие поля в обёртке композера
    // (баннеры плагинов) проверяются ниже как обычные интерактивные элементы.
    const editor = target?.closest<HTMLElement>(COMPOSER_EDITOR_SELECTOR) ?? null;
    const editorRoot = findComposerRoot(editor);

    let root: HTMLElement | null = null;
    let inEditor = false;

    if (editor && editorRoot) {
      // Только поле композера открытого чата, привязанное к SDK; редакторы
      // очереди и правки сообщений печатают пробел как обычно.
      if (!isElementVisible(editorRoot, win) || !host.canDictateInto(editorRoot, false)) return;
      root = editorRoot;
      inEditor = true;
    } else if (host.holdSpaceAnywhere?.() ?? false) {
      // Фокус на кнопке, ссылке, поле, вкладке, плеере и т. п.: Пробел — их действие.
      if (target && target !== doc.body && target !== doc.documentElement && target.closest(INTERACTIVE_SELECTOR)) return;
      root = resolveUnfocusedComposerRoot();
      if (!root) return;
    } else {
      return;
    }

    consume(event);
    swallowSpaceUp = true;
    const currentHold = {
      root,
      inEditor,
      started: false,
      starting: false,
      released: false,
      finish: "draft" as SpaceFinish,
    };
    hold = currentHold;
    holdTimer = setTimeout(() => {
      holdTimer = undefined;
      if (hold !== currentHold) return;
      if (!isElementVisible(root!, win) || blockedByOverlay() || host.getSessionState() !== "idle") {
        flushTap();
        return;
      }
      currentHold.starting = true;
      refocusRoot = root!;
      void host.startRecording(root!).then((started) => {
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
    }, resolveDelayMs());
  };

  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key === "Enter") {
      swallowedEnter = false;
    }
    if (isSpaceKey(event) && swallowSpaceUp) {
      consume(event);
      swallowSpaceUp = false;
      if (hold && (hold.started || hold.starting)) {
        releaseHold("draft");
      } else {
        flushTap();
      }
    }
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
  doc.addEventListener("focusin", onFocusIn, true);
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
      lastActiveRoot = null;
      clearHoldTimer();
      win.removeEventListener("keydown", onKeyDown, true);
      win.removeEventListener("keyup", onKeyUp, true);
      doc.removeEventListener("focusin", onFocusIn, true);
      doc.removeEventListener("pointerdown", onPointerDown, true);
      doc.removeEventListener("visibilitychange", onVisibilityChange);
      win.removeEventListener("blur", onBlur);
    },
  };
}
