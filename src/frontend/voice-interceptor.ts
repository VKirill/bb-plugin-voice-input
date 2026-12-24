// Контент-скрипт перехвата кнопки микрофона и управления живой панелью записи в BB.
// 1. Перехватывает клик на микрофон, запуская глобальную сессию плагина.
// 2. Отображает аккуратную панель записи с живой анимацией звуковой волны в поле ввода.
// 3. Следует за пользователем при переходах между чатами без бесконечных циклов DOM и просадок FPS.

import { COMPOSER_EDITOR_SELECTOR, getComposerCaretOffset, rememberComposerCaretFromDocument } from "./composer-insert.ts";
import { globalVoiceSession, type VoiceTarget } from "./global-voice-session.ts";
import type { PluginComposerApi } from "@get-bb/plugin-sdk/app";
import { manualImprovement } from "./manual-improvement.ts";
import { mountActiveSessionKeys } from "./session-keys.ts";
import { mountSpaceHoldDictation } from "./space-hold.ts";
import {
  DICTATION_BEHAVIOR_EVENT,
  dictationBehaviorFromSettings,
  publishDictationBehavior,
  readDictationBehavior,
  type DictationBehavior,
} from "./dictation-behavior.ts";
import { loadFrontendLanguage, observeFrontendLanguage, subscribeFrontendLanguage, words } from "./words.ts";
import {
  HOTKEY_EVENT,
  createPttState,
  detectHotkeyPlatform,
  eventMatchesHotkey,
  hotkeyFromSettings,
  pttInterrupted,
  pttKeyDown,
  pttKeyUp,
  pttTimerFired,
  readPublishedHotkeyConfig,
  shouldIgnoreTypingTarget,
  type PttState,
  type VoiceHotkeyConfig,
} from "./hotkey.ts";

export function findVoiceButton(target: EventTarget | null): HTMLElement | null {
  if (!target) return null;
  const isNode = typeof Node !== "undefined" ? target instanceof Node : true;
  if (!isNode) return null;
  const element =
    typeof Element !== "undefined" && !(target instanceof Element)
      ? (target as { parentElement?: HTMLElement | null }).parentElement
      : (target as HTMLElement);
  if (!element || typeof element.closest !== "function") return null;

  const button = element.closest("button");
  if (!button) return null;

  // Исключаем кнопки самой плашки записи (подтвердить / отменить / бейдж)
  if (button.closest("#bb-voice-active-bar")) {
    return null;
  }

  // Кнопка микрофона ОБЯЗАНА находиться в ряду действий поля ввода: там лежат свои кнопки BB.
  // Это исключает ложные срабатывания на треды в сайдбаре, ссылки, сообщения агента и на значки других
  // плагинов, которые те вставляют в само поле ввода: у квадратика помощника Lane Pilot в подсказке стоит
  // название задачи, и слово «voice» или «mic» в нём включало запись (2026-11-10).
  const inActionRow =
    button.closest("[data-promptbox-action-row]") !== null ||
    button.hasAttribute("data-promptbox-voice-trigger") ||
    button.hasAttribute("data-promptbox-voice-action") ||
    button.hasAttribute("data-voice-recording");
  if (!inActionRow) return null;

  // 1. Проверка aria-label и title на голосовые ключевые слова
  const aria = (button.getAttribute("aria-label") || "").trim().toLowerCase();
  const title = (button.getAttribute("title") || "").trim().toLowerCase();
  const hasVoiceLabel =
    aria.includes("голос") ||
    aria.includes("voice") ||
    aria.includes("микрофон") ||
    aria.includes("mic") ||
    title.includes("голос") ||
    title.includes("voice") ||
    title.includes("микрофон") ||
    title.includes("mic");

  // 2. Проверка data-атрибутов
  const hasVoiceAttr =
    button.hasAttribute("data-promptbox-voice-trigger") ||
    button.hasAttribute("data-promptbox-voice-action") ||
    button.hasAttribute("data-voice-recording");

  // 3. Проверка SVG иконки микрофона (Hugeicons Mic02Icon в BB)
  let hasMicSvg = false;
  const svg = button.querySelector("svg");
  if (svg) {
    const paths = svg.querySelectorAll("path");
    for (let i = 0; i < paths.length; i++) {
      const d = paths[i]?.getAttribute("d") || "";
      if (
        d.includes("12 18V22") ||
        d.includes("8 6C8 3.79086") ||
        d.includes("12 18H11.5208") ||
        d.includes("16 11V6Z")
      ) {
        hasMicSvg = true;
        break;
      }
    }
  }

  if (hasVoiceLabel || hasVoiceAttr || hasMicSvg) {
    return button;
  }

  return null;
}

export function findNativeSendButton(target: EventTarget | null): HTMLElement | null {
  if (!target) return null;
  const isNode = typeof Node !== "undefined" ? target instanceof Node : true;
  if (!isNode) return null;
  const element =
    typeof Element !== "undefined" && !(target instanceof Element)
      ? (target as { parentElement?: HTMLElement | null }).parentElement
      : (target as HTMLElement);
  if (!element || typeof element.closest !== "function") return null;

  const button = element.closest<HTMLButtonElement>("button");
  if (!button || button.disabled || button.closest("#bb-voice-active-bar")) return null;
  if (button.hasAttribute("data-promptbox-send") && button.closest("[data-promptbox]")) return button;
  if (!button.closest("[data-promptbox-action-row]")) return null;

  const labelledSend = /^(send|отправить)(?:$|\s*\()/iu;
  return button.getAttribute("type") === "submit" ||
    labelledSend.test(button.getAttribute("aria-label")?.trim() ?? "") ||
    labelledSend.test(button.getAttribute("title")?.trim() ?? "") ? button : null;
}

// Сервер принимает заголовок до 500 символов; контекст треда обрезает его до 400.
const MAX_THREAD_TITLE_CHARS = 400;

function routeThreadId(): string | undefined {
  if (typeof window === "undefined") return undefined;
  return /\/threads\/([^/?#]+)/.exec(window.location.pathname)?.[1]
    ?? /#(thr_[a-z0-9]+)/.exec(window.location.hash ?? "")?.[1];
}

/** Композер относится к открытому сейчас треду (или к новому треду вне треда). */
function composerMatchesRoute(composer: PluginComposerApi): boolean {
  const threadId = routeThreadId();
  return composer.scope.kind === "thread" ? composer.scope.threadId === threadId : !threadId;
}

export function resolveCurrentVoiceTarget(root?: HTMLElement | null): VoiceTarget {
  const anchor = root ?? (typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null);
  const composer = manualImprovement.getComposerForElement(anchor);
  let promptContext: string | undefined;
  try {
    // Поле ввода ищем только внутри композера цели (или первого композера страницы,
    // как раньше): посторонние textarea и редакторы на странице не читаем.
    const composerRoot = anchor?.closest?.<HTMLElement>("[data-app-composer], [data-promptbox]") ?? null;
    const scopeRoot = composerRoot?.closest<HTMLElement>("[data-app-composer]") ?? composerRoot
      ?? (typeof document !== "undefined" ? document : null);
    const editor = scopeRoot?.querySelector<HTMLElement>(COMPOSER_EDITOR_SELECTOR);
    if (composer) {
      const full = composer.draft.text;
      const caret = editor ? getComposerCaretOffset(editor, full) : null;
      const before = caret !== null ? full.slice(0, caret) : full;
      if (before.trim()) promptContext = before.slice(-800);
    } else if (editor?.textContent) {
      promptContext = editor.textContent.slice(-800);
    }
  } catch {}

  const originPath = typeof window !== "undefined" ? window.location.pathname + window.location.search + window.location.hash : "/";

  let projectId: string | undefined =
    composer?.scope.kind === "new-thread" && composer.scope.projectId ? composer.scope.projectId : undefined;
  let threadId: string | undefined =
    composer?.scope.kind === "thread" ? composer.scope.threadId : undefined;

  if (typeof window !== "undefined") {
    const pathname = window.location.pathname;
    const projectThreadMatch = /\/projects\/([^/]+)\/threads\/([^/]+)/.exec(pathname);
    if (composer) {
      // Цель задаёт сам композер; проект из адреса берём, только если это тот же тред.
      if (composer.scope.kind === "thread" && projectThreadMatch && threadId === projectThreadMatch[2]) {
        projectId = projectThreadMatch[1];
      }
    } else {
      // Без композера — как раньше: цель по адресу страницы.
      if (projectThreadMatch) {
        projectId = projectThreadMatch[1];
        threadId = projectThreadMatch[2];
      } else {
        const threadMatch = /\/threads\/([^/]+)/.exec(pathname);
        if (threadMatch) {
          threadId = threadMatch[1];
        }
      }

      if (!threadId && window.location.hash) {
        const hashMatch = /#(thr_[a-z0-9]+)/.exec(window.location.hash);
        if (hashMatch) {
          threadId = hashMatch[1];
        }
      }
    }
  }

  let threadTitle = "";
  // Заголовок страницы относится к треду из адреса, а не к композеру другого треда.
  if (!composer || composerMatchesRoute(composer)) {
    try {
      const headerTitle = document.querySelector("header h1, [data-thread-title]")?.textContent?.trim();
      if (headerTitle) {
        threadTitle = headerTitle;
      } else if (document.title && !document.title.startsWith("bb")) {
        threadTitle = document.title.split("·")[0]?.trim() || "";
      }
    } catch {}
  }
  threadTitle = threadTitle.slice(0, MAX_THREAD_TITLE_CHARS);

  return threadId
    ? { kind: "thread", threadId, projectId, originPath, threadTitle, promptContext }
    : { kind: "new-thread", projectId, originPath, threadTitle: "", promptContext };
}

function findPromptBoxInRoot(root: HTMLElement | null): HTMLElement | null {
  if (!root || root.isConnected === false) return null;
  if (typeof root.matches === "function" && root.matches("[data-promptbox]")) return root;
  return typeof root.querySelector === "function" ? root.querySelector<HTMLElement>("[data-promptbox]") : null;
}

function recordFixDiagnostic(event: string, data: Record<string, unknown>): void {
  if (typeof window === "undefined") return;
  const host = window as unknown as { __BB_VOICE_DEBUG__?: boolean; __bbVoiceFixLog?: unknown[] };
  if (!host.__BB_VOICE_DEBUG__) return;
  if (!Array.isArray(host.__bbVoiceFixLog)) host.__bbVoiceFixLog = [];
  host.__bbVoiceFixLog.push({ prefix: "[FIX]", event, at: Date.now(), ...data });
  if (host.__bbVoiceFixLog.length > 50) host.__bbVoiceFixLog.shift();
}

export function toggleVoiceRecording(root?: HTMLElement | null) {
  const snapshot = globalVoiceSession.getSnapshot();
  if (snapshot.state === "recording") {
    void globalVoiceSession.stopAndTranscribe();
  } else if (snapshot.state === "idle") {
    const sourceRoot = root?.closest?.<HTMLElement>("[data-app-composer], [data-promptbox]") ?? null;
    const composer = manualImprovement.getComposerForElement(root ?? null);
    const target = resolveCurrentVoiceTarget(root);
    recordFixDiagnostic("toggle-start", {
      hasComposer: Boolean(composer),
      composerKey: composer?.key ?? null,
      hasSourceRoot: Boolean(sourceRoot),
      targetKind: target.kind,
      threadId: target.threadId ?? null,
    });
    void globalVoiceSession.startRecording(target, composer ?? undefined, sourceRoot);
  }
}

/** Старт по горячей клавише: пишем в композер, где стоит фокус (если он привязан). */
export function startRecordingFromFocus(): Promise<boolean> {
  const focused = typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;
  const sourceRoot = focused?.closest?.<HTMLElement>("[data-app-composer], [data-promptbox]") ?? null;
  rememberComposerCaretFromDocument(sourceRoot);
  const composer = manualImprovement.getComposerForElement(focused);
  const target = resolveCurrentVoiceTarget();
  return sourceRoot
    ? globalVoiceSession.startRecording(target, composer ?? undefined, sourceRoot)
    : globalVoiceSession.startRecording(target, composer ?? undefined);
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes.toString().padStart(2, "0")}:${seconds.toString().padStart(2, "0")}`;
}

const BAR_WIDTH = 3;
const BAR_GAP = 2;
const BAR_PITCH = BAR_WIDTH + BAR_GAP;

const CHECK_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M20 6L9 17l-5-5"/></svg>`;
const SEND_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="M5 12l7-7 7 7"/></svg>`;
const SPINNER_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" style="animation:bb-voice-spin 0.9s linear infinite;"><path d="M12 2v4m0 12v4M4.93 4.93l2.83 2.83m8.48 8.48l2.83 2.83M2 12h4m12 0h4M4.93 19.07l2.83-2.83m8.48-8.48l2.83-2.83"/></svg>`;

function ensureVoiceStyles() {
  if (typeof document === "undefined") return;
  if (!document.getElementById("bb-voice-style")) {
    const style = document.createElement("style");
    style.id = "bb-voice-style";
    style.textContent = `
      @keyframes bb-voice-spin {
        from { transform: rotate(0deg); }
        to { transform: rotate(360deg); }
      }
    `;
    document.head.appendChild(style);
  }
}

export function mountVoiceInputInterceptor({ signal }: { signal?: AbortSignal } = {}) {
  ensureVoiceStyles();
  void loadFrontendLanguage(signal);
  const stopObservingLanguage = observeFrontendLanguage();

  let lastTriggerTime = 0;
  let lastPointerDownAt = 0;
  let nativeSendPress: { button: HTMLElement; at: number } | null = null;
  // A pointer click always follows its pointerdown, which already acted if it hit our button.
  // If it started elsewhere, the click is a leftover from a tap on whatever was there before:
  // on touch, bb sends on pointerup and swaps Send for the mic, and starting a recording puts
  // the bar's buttons under the finger.
  const isLeftoverClick = (event: Event, now = Date.now()) =>
    event.type === "click" && (event as MouseEvent).detail > 0 && now - lastPointerDownAt < 1500;
  let barElement: HTMLElement | null = null;
  let canvasElement: HTMLCanvasElement | null = null;
  let spinnerElement: HTMLElement | null = null;
  let timerElement: HTMLElement | null = null;
  let confirmBtnElement: HTMLButtonElement | null = null;
  let cancelBtnElement: HTMLButtonElement | null = null;
  let badgeElement: HTMLButtonElement | null = null;
  let badgeLabel: HTMLElement | null = null;
  let lastBadgeVisible: boolean | null = null;
  let lastBadgeTitle = "";
  let animationFrameId: number | null = null;
  let syncIntervalId: number | null = null;
  let floatingTimeoutId: number | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let promptBoxObserver: MutationObserver | null = null;
  let observedPromptBox: HTMLElement | null = null;
  let styledActionRow: HTMLElement | null = null;

  const clearStyledActionRow = () => {
    if (!styledActionRow) return;
    styledActionRow.style.removeProperty("left");
    styledActionRow.style.removeProperty("right");
    styledActionRow.style.removeProperty("width");
    styledActionRow = null;
  };

  const resolveSessionPromptBox = (): { promptBox: HTMLElement | null; isTargetVisible: boolean } => {
    const snapshot = globalVoiceSession.getSnapshot();
    const composerKey = globalVoiceSession.getComposerKey();
    const sourceRoot = globalVoiceSession.getSourceRoot();

    // 1. Привязанный SDK-композер текущей сессии (устойчив к перерендерам React).
    if (composerKey) {
      const boundPromptBox = findPromptBoxInRoot(manualImprovement.getRootForComposer(composerKey));
      if (boundPromptBox) {
        return { promptBox: boundPromptBox, isTargetVisible: true };
      }
    }

    // 2. Исходный DOM-корень, из которого нажали микрофон (в том числе непривязанный сайд-чат).
    const sourcePromptBox = findPromptBoxInRoot(sourceRoot);
    if (sourcePromptBox) {
      return { promptBox: sourcePromptBox, isTargetVisible: true };
    }

    // 3. Возврат в исходный тред после навигации, когда React смонтировал новый композер с тем же scope.
    if (snapshot.target) {
      const scope =
        snapshot.target.kind === "thread"
          ? `thread:${snapshot.target.threadId ?? ""}`
          : `new-thread:${snapshot.target.projectId ?? ""}`;
      const scopedComposer = manualImprovement.getComposerForScope(scope);
      if (scopedComposer) {
        const scopedPromptBox = findPromptBoxInRoot(manualImprovement.getRootForComposer(scopedComposer.key));
        if (scopedPromptBox) {
          return { promptBox: scopedPromptBox, isTargetVisible: true };
        }
      }
    }

    // 4. Целевой чат не на экране (перешли в другой чат или закрыли сайд-чат) либо запуск без корня.
    const fallbackPromptBox = document.querySelector<HTMLElement>("[data-promptbox]");
    if (composerKey || sourceRoot) {
      return { promptBox: fallbackPromptBox, isTargetVisible: false };
    }

    const currentPath = window.location.pathname + window.location.hash;
    const isCurrentRoute =
      snapshot.target?.kind === "thread" && snapshot.target.threadId
        ? currentPath.includes(snapshot.target.threadId)
        : !currentPath.includes("/threads/") && !currentPath.includes("#thr_");
    return { promptBox: fallbackPromptBox, isTargetVisible: isCurrentRoute };
  };

  const resolveBarParts = (promptBox: HTMLElement | null) => {
    const promptBoxMain = promptBox
      ? (promptBox.matches("[data-promptbox-main]") ? promptBox : promptBox.querySelector<HTMLElement>("[data-promptbox-main]"))
      : null;
    const actionRow = promptBox?.querySelector<HTMLElement>("[data-promptbox-action-row]") ?? null;
    // Компактный режим проверяем только внутри выбранного promptBox, чтобы свёрнутый
    // основной чат не переводил в компактный вид панель развёрнутого сайд-чата.
    const isCompact = Boolean(
      promptBox?.hasAttribute("data-promptbox-compact") ||
      promptBox?.querySelector("[data-promptbox-compact]") !== null ||
      (actionRow && (
        actionRow.classList.contains("gap-0") ||
        actionRow.classList.contains("right-2") ||
        (actionRow.parentElement && window.getComputedStyle(actionRow).position === "absolute")
      ))
    );
    const targetContainer = isCompact
      ? (promptBoxMain || promptBox || actionRow)
      : (actionRow || promptBoxMain || promptBox);
    return { promptBoxMain, actionRow, isCompact, targetContainer };
  };

  let cssWidth = 0;
  let cssHeight = 0;
  let dpr = 1;
  let cachedCtx: CanvasRenderingContext2D | null = null;
  let frameCount = 0;
  const bars: number[] = [];

  const updateCanvasDimensions = () => {
    if (!canvasElement) return;
    dpr = window.devicePixelRatio || 1;
    const rect = canvasElement.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;
    if (w > 0 && h > 0 && (w !== cssWidth || h !== cssHeight)) {
      cssWidth = w;
      cssHeight = h;
      canvasElement.width = Math.round(w * dpr);
      canvasElement.height = Math.round(h * dpr);
      if (!cachedCtx) {
        cachedCtx = canvasElement.getContext("2d");
      }
      if (cachedCtx) {
        cachedCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }
  };

  // Единый перехватчик событий клика/нажатия на микрофон (и на штатную кнопку отправки во время распознавания)
  const handleMicTrigger = (event: Event) => {
    const now = Date.now();
    if (event.type === "pointerdown") {
      lastPointerDownAt = now;
      nativeSendPress = null;
    }

    const sendButton = findNativeSendButton(event.target);
    if (sendButton) {
      const mouse = event as MouseEvent;
      if (mouse.button !== 0 || mouse.altKey || mouse.ctrlKey || mouse.metaKey || mouse.shiftKey) return;
      const isContinuation = event.type === "click" && mouse.detail > 0 &&
        nativeSendPress?.button === sendButton && now - nativeSendPress.at < 1500;
      const composer = manualImprovement.getComposerForElement(sendButton);
      if (!isContinuation && (!composer || composer.key !== globalVoiceSession.getComposerKey() ||
        !globalVoiceSession.requestSendAfterTranscription())) return;
      nativeSendPress = event.type === "pointerdown" ? { button: sendButton, at: now } : null;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      return;
    }

    const micButton = findVoiceButton(event.target);
    if (!micButton) return;

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    if (isLeftoverClick(event, now)) return;

    if (now - lastTriggerTime < 350) return;
    lastTriggerTime = now;

    rememberComposerCaretFromDocument(micButton.closest<HTMLElement>("[data-app-composer], [data-promptbox]"));
    toggleVoiceRecording(micButton);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const micButton = event.target ? findVoiceButton(event.target) : null;
    if (micButton) {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        rememberComposerCaretFromDocument(micButton.closest<HTMLElement>("[data-app-composer], [data-promptbox]"));
        toggleVoiceRecording(micButton);
        return;
      }
    }

  };

  const hotkeyPlatform = detectHotkeyPlatform();
  let hotkeyConfig: VoiceHotkeyConfig = readPublishedHotkeyConfig();
  let currentBehavior: DictationBehavior = readDictationBehavior();
  globalVoiceSession.setBehavior(currentBehavior);
  let pttState: PttState = createPttState();
  let pttTimer: number | null = null;

  const focusComposer = (root: HTMLElement) => {
    const composer = manualImprovement.getComposerForElement(root);
    if (composer && typeof (composer as { focus?: () => void }).focus === "function") {
      (composer as { focus: () => void }).focus();
      return;
    }
    root.querySelector<HTMLElement>('[contenteditable="true"], textarea')?.focus();
  };

  // Удержание Пробела монтируется первым: Enter во время удержания обрабатывает оно
  // (spaceEnterSend), а не общий обработчик Enter во время сессии.
  const spaceDictation = mountSpaceHoldDictation({
    doc: document,
    win: window,
    holdSpaceEnabled: () => currentBehavior.holdSpace,
    holdSpaceAnywhere: () => currentBehavior.holdSpaceAnywhere,
    holdDelayMs: () => currentBehavior.spaceHoldDelayMs,
    spaceEnterSend: () => currentBehavior.spaceEnterSend,
    canDictateInto: (root, unfocused) => {
      const composer = manualImprovement.getComposerForElement(root);
      return Boolean(composer && (!unfocused || composerMatchesRoute(composer)));
    },
    getSessionState: () => globalVoiceSession.getSnapshot().state,
    startRecording: async (root) => {
      rememberComposerCaretFromDocument(root);
      const composer = manualImprovement.getComposerForElement(root);
      const target = resolveCurrentVoiceTarget(root);
      return await globalVoiceSession.startRecording(target, composer ?? undefined, root);
    },
    stopRecording: (opts) => globalVoiceSession.stopAndTranscribe(opts),
    cancelRecording: () => globalVoiceSession.cancelRecording(),
    insertSpace: (root) => {
      try {
        const composer = manualImprovement.getComposerForElement(root);
        if (composer) {
          composer.insert(" ");
          return;
        }
      } catch {}
      try {
        document.execCommand("insertText", false, " ");
      } catch {}
    },
    focusComposer,
  });
  const sessionKeys = mountActiveSessionKeys({
    doc: document,
    win: window,
    sendOnEnterDuringTranscription: () => currentBehavior.sendOnEnterDuringTranscription,
    isBoundComposer: (root) => manualImprovement.getComposerForElement(root) !== null,
    isSessionComposer: (root, unfocused) => {
      const key = globalVoiceSession.getComposerKey();
      const composer = manualImprovement.getComposerForElement(root);
      return key !== null && composer?.key === key && (!unfocused || composerMatchesRoute(composer));
    },
    getSessionState: () => globalVoiceSession.getSnapshot().state,
    stopRecording: (opts) => globalVoiceSession.stopAndTranscribe(opts),
    requestSendAfterTranscription: () => globalVoiceSession.requestSendAfterTranscription(),
    cancelRecording: () => globalVoiceSession.cancelRecording(),
    focusComposer,
  });
  // Пока клавишу держат, человек сам решает, когда закончить: тишина не в счёт.
  globalVoiceSession.setAutoStopSuppressor(() => pttState.mode === "holding" || spaceDictation.isHolding());

  const applyPttAction = (action: "start" | "stop" | "cancel" | "none") => {
    if (action === "cancel") {
      if (globalVoiceSession.getSnapshot().state === "recording") globalVoiceSession.cancelRecording();
      return;
    }
    if (action === "start") {
      const snapshot = globalVoiceSession.getSnapshot();
      if (snapshot.state === "idle") {
        void startRecordingFromFocus();
      }
    } else if (action === "stop") {
      const snapshot = globalVoiceSession.getSnapshot();
      if (snapshot.state === "recording") {
        const { promptBox, isTargetVisible } = resolveSessionPromptBox();
        if (isTargetVisible && promptBox) {
          rememberComposerCaretFromDocument(promptBox);
        }
        void globalVoiceSession.stopAndTranscribe();
      }
    }
  };

  const clearPttTimer = () => {
    if (pttTimer !== null) {
      window.clearTimeout(pttTimer);
      pttTimer = null;
    }
  };

  const armPttTimer = (delayMs: number) => {
    clearPttTimer();
    if (delayMs <= 0) return;
    pttTimer = window.setTimeout(() => {
      pttTimer = null;
      const next = pttTimerFired(pttState, Date.now());
      pttState = next.state;
      applyPttAction(next.action);
    }, delayMs);
  };

  const interruptPtt = () => {
    const next = pttInterrupted(pttState);
    if (next.action === "none") return;
    pttState = next.state;
    clearPttTimer();
    applyPttAction(next.action);
  };

  const onHotkeyDown = (event: KeyboardEvent) => {
    if (document.documentElement.dataset.bbVoiceHotkeyCapture === "1") return;
    if (event.repeat) return;
    if (!eventMatchesHotkey(event, hotkeyConfig, hotkeyPlatform)) {
      interruptPtt();
      return;
    }
    if (shouldIgnoreTypingTarget(hotkeyConfig, event.target as { closest?: (selector: string) => unknown } | null)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    // A latched recording may have ended without the key (silence, mic click): start fresh.
    if (pttState.mode === "latched" && globalVoiceSession.getSnapshot().state !== "recording") {
      pttState = createPttState();
    }
    const next = pttKeyDown(pttState, Date.now());
    pttState = next.state;
    clearPttTimer();
    applyPttAction(next.action);
  };

  const onHotkeyUp = (event: KeyboardEvent) => {
    if (document.documentElement.dataset.bbVoiceHotkeyCapture === "1") return;
    if (!eventMatchesHotkey(event, hotkeyConfig, hotkeyPlatform)) return;
    event.preventDefault();
    const next = pttKeyUp(pttState, Date.now());
    pttState = next.state;
    if (next.delayMs > 0) {
      armPttTimer(next.delayMs);
    } else {
      clearPttTimer();
      applyPttAction(next.action);
    }
  };

  const onHotkeyConfig = (event: Event) => {
    const detail = (event as CustomEvent<VoiceHotkeyConfig>).detail;
    if (detail && typeof detail === "object") {
      hotkeyConfig = detail;
    } else {
      hotkeyConfig = readPublishedHotkeyConfig();
    }
  };

  const loadHotkeyFromServer = () => {
    void fetch("/api/v1/plugins/voice-input/rpc/state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "null",
    })
      .then((res) => res.json())
      .then((raw: unknown) => {
        const payload =
          raw && typeof raw === "object" && "result" in raw
            ? (raw as { result: { settings?: Record<string, unknown> } }).result
            : (raw as { settings?: Record<string, unknown> });
        if (payload?.settings) {
          hotkeyConfig = hotkeyFromSettings(payload.settings, hotkeyPlatform);
          publishDictationBehavior(dictationBehaviorFromSettings(payload.settings));
        }
      })
      .catch(() => {});
  };

  const onBehaviorConfig = (event: Event) => {
    const detail = (event as CustomEvent<DictationBehavior>).detail;
    currentBehavior = detail && typeof detail === "object" ? detail : readDictationBehavior();
    globalVoiceSession.setBehavior(currentBehavior);
  };

  const onSelectionChange = () => {
    const snapshot = globalVoiceSession.getSnapshot();
    if (snapshot.state !== "idle") {
      const { promptBox, isTargetVisible } = resolveSessionPromptBox();
      if (!isTargetVisible || !promptBox) return;
      rememberComposerCaretFromDocument(promptBox);
      return;
    }
    rememberComposerCaretFromDocument();
  };

  // Окно потеряло фокус с зажатой клавишей диктовки — почти всегда Alt+Tab
  // (Cmd+Tab): это переключение окон, не диктовка.
  const onWindowBlur = interruptPtt;

  window.addEventListener("pointerdown", handleMicTrigger, { capture: true, signal });
  window.addEventListener("click", handleMicTrigger, { capture: true, signal });
  window.addEventListener("keydown", onKeyDown, { capture: true, signal });
  window.addEventListener("keydown", onHotkeyDown, { capture: true, signal });
  window.addEventListener("keyup", onHotkeyUp, { capture: true, signal });
  window.addEventListener(HOTKEY_EVENT, onHotkeyConfig, { signal });
  window.addEventListener(DICTATION_BEHAVIOR_EVENT, onBehaviorConfig, { signal });
  window.addEventListener("blur", onWindowBlur, { signal });
  document.addEventListener("selectionchange", onSelectionChange, { signal });
  loadHotkeyFromServer();

  document.addEventListener("pointerdown", handleMicTrigger, { capture: true, signal });
  document.addEventListener("click", handleMicTrigger, { capture: true, signal });

  // Создание DOM-элементов панели один раз
  const createBarElement = () => {
    const bar = document.createElement("div");
    bar.id = "bb-voice-active-bar";
    bar.setAttribute("data-bb-ru-skip", "");

    // Кнопка отмены [ X ]
    const cancelBtn = document.createElement("button");
    cancelBtn.id = "bb-voice-cancel-btn";
    cancelBtn.type = "button";
    cancelBtn.title = words().voice.cancelRecording;
    cancelBtn.setAttribute("aria-label", words().voice.cancelRecording);
    cancelBtn.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>`;
    cancelBtn.style.cssText = `display:flex;width:34px;height:34px;min-width:34px;min-height:34px;align-items:center;justify-content:center;border-radius:9999px;border:none;background:transparent;cursor:pointer;color:var(--muted-foreground,#71717a);flex-shrink:0;touch-action:manipulation;-webkit-tap-highlight-color:transparent;user-select:none;`;

    let isCanceling = false;
    const handleCancel = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (isLeftoverClick(e)) return;
      if (isCanceling) return;
      isCanceling = true;
      setTimeout(() => {
        isCanceling = false;
      }, 800);
      globalVoiceSession.cancelRecording();
    };
    cancelBtn.addEventListener("pointerdown", handleCancel, { capture: true });
    cancelBtn.addEventListener("click", handleCancel, { capture: true });
    cancelBtnElement = cancelBtn;
    bar.appendChild(cancelBtn);

    // Центр: волна + таймер + бейдж
    const center = document.createElement("div");
    center.id = "bb-voice-center-wrap";
    center.style.cssText = `position:relative;display:flex;min-width:0;flex:1;align-items:center;height:28px;gap:8px;`;

    canvasElement = document.createElement("canvas");
    canvasElement.style.cssText = `flex:1;height:100%;display:block;min-width:40px;-webkit-mask-image:linear-gradient(to right, transparent 0%, black 48px);mask-image:linear-gradient(to right, transparent 0%, black 48px);`;
    center.appendChild(canvasElement);

    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        updateCanvasDimensions();
      });
      resizeObserver.observe(canvasElement);
    }

    spinnerElement = document.createElement("span");
    spinnerElement.id = "bb-voice-spinner";
    spinnerElement.innerHTML = SPINNER_SVG;
    spinnerElement.style.cssText = `display:none;align-items:center;justify-content:center;flex-shrink:0;color:var(--muted-foreground,#71717a);`;
    center.appendChild(spinnerElement);

    timerElement = document.createElement("span");
    timerElement.style.cssText = `flex-shrink:0;font-family:monospace;font-size:12px;font-weight:600;color:var(--foreground,#27272a);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;`;
    center.appendChild(timerElement);

    const badge = document.createElement("button");
    badge.type = "button";
    badge.id = "bb-voice-badge";
    badge.style.cssText = `display:none;align-items:center;gap:5px;flex-shrink:0;max-width:220px;padding:3px 10px;border-radius:9999px;background:rgba(239,68,68,0.12);color:#ef4444;font-size:11px;font-weight:500;border:1px solid rgba(239,68,68,0.25);cursor:pointer;touch-action:manipulation;`;
    badge.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="flex-shrink:0;"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`;
    
    badgeLabel = document.createElement("span");
    badgeLabel.style.cssText = `overflow:hidden;text-overflow:ellipsis;white-space:nowrap;`;
    badge.appendChild(badgeLabel);

    badge.onclick = (e) => {
      e.stopPropagation();
      const snapshot = globalVoiceSession.getSnapshot();
      if (snapshot.target?.originPath) {
        window.history.pushState(null, "", snapshot.target.originPath);
        window.dispatchEvent(new PopStateEvent("popstate"));
      }
    };
    badgeElement = badge;
    center.appendChild(badgeElement);

    bar.appendChild(center);

    // Кнопка подтверждения [ ✓ ]
    const confirmBtn = document.createElement("button");
    confirmBtn.id = "bb-voice-confirm-btn";
    confirmBtn.type = "button";
    confirmBtn.title = words().voice.finishRecording;
    confirmBtn.setAttribute("aria-label", words().voice.finishRecording);
    confirmBtn.innerHTML = CHECK_SVG;
    confirmBtn.style.cssText = `display:flex;width:34px;height:34px;min-width:34px;min-height:34px;align-items:center;justify-content:center;border-radius:9999px;border:none;background:#ef4444;color:#ffffff;cursor:pointer;flex-shrink:0;box-shadow:0 1px 3px rgba(0,0,0,0.3);touch-action:manipulation;-webkit-tap-highlight-color:transparent;user-select:none;`;

    let lastStopClickAt = 0;
    let lastSendClickAt = 0;
    const handleConfirm = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      const now = Date.now();
      if (isLeftoverClick(e, now)) return;
      const state = globalVoiceSession.getSnapshot().state;
      if (state === "recording") {
        if (now - lastStopClickAt < 400) return;
        lastStopClickAt = now;
        void globalVoiceSession.stopAndTranscribe();
        return;
      }
      if (state === "transcribing") {
        if (now - lastSendClickAt < 400) return;
        lastSendClickAt = now;
        globalVoiceSession.requestSendAfterTranscription();
      }
    };
    confirmBtn.addEventListener("pointerdown", handleConfirm, { capture: true });
    confirmBtn.addEventListener("click", handleConfirm, { capture: true });
    confirmBtnElement = confirmBtn;
    bar.appendChild(confirmBtn);

    return bar;
  };

  const updateBadge = (visible: boolean, targetTitle: string) => {
    if (!badgeElement || !badgeLabel) return;
    if (visible !== lastBadgeVisible) {
      badgeElement.style.display = visible ? "flex" : "none";
      lastBadgeVisible = visible;
    }
    if (visible && (targetTitle !== lastBadgeTitle || badgeLabel.textContent !== words().voice.badgeLabel(targetTitle))) {
      badgeLabel.textContent = words().voice.badgeLabel(targetTitle);
      badgeElement.title = words().voice.badgeTitle(targetTitle);
      lastBadgeTitle = targetTitle;
    }
  };

  const updatePromptBoxObserver = (currentPromptBox: HTMLElement | null) => {
    if (currentPromptBox === observedPromptBox) return;

    if (promptBoxObserver) {
      promptBoxObserver.disconnect();
      promptBoxObserver = null;
      observedPromptBox = null;
    }

    if (currentPromptBox) {
      observedPromptBox = currentPromptBox;
      promptBoxObserver = new MutationObserver(() => {
        syncBarPosition();
      });
      promptBoxObserver.observe(currentPromptBox, {
        attributes: true,
        attributeFilter: ["data-promptbox-compact", "class", "style"],
      });
    }
  };

  // Проверка и синхронизация позиции бара без вызова бесконечных циклов и reflow
  const syncBarPosition = () => {
    const snapshot = globalVoiceSession.getSnapshot();
    if (snapshot.state === "idle") {
      if (barElement) {
        barElement.remove();
        barElement = null;
        canvasElement = null;
        spinnerElement = null;
        cachedCtx = null;
        timerElement = null;
        confirmBtnElement = null;
        cancelBtnElement = null;
        badgeElement = null;
        badgeLabel = null;
        lastBadgeVisible = null;
        lastBadgeTitle = "";
      }
      if (promptBoxObserver) {
        promptBoxObserver.disconnect();
        promptBoxObserver = null;
        observedPromptBox = null;
      }
      clearStyledActionRow();
      if (animationFrameId !== null) {
        cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
      }
      if (syncIntervalId !== null) {
        clearInterval(syncIntervalId);
        syncIntervalId = null;
      }
      if (floatingTimeoutId !== null) {
        clearTimeout(floatingTimeoutId);
        floatingTimeoutId = null;
      }
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
      return;
    }

    const { promptBox, isTargetVisible } = resolveSessionPromptBox();
    updatePromptBoxObserver(promptBox);

    if (!barElement) {
      barElement = createBarElement();
      startCanvasWaveform();
    }

    const { actionRow, isCompact, targetContainer } = resolveBarParts(promptBox);

    const targetTitle =
      snapshot.target?.threadTitle || (snapshot.target?.kind === "new-thread" ? words().voice.newChat : words().voice.chat);
    const isTranscribing = snapshot.state === "transcribing";

    const cancelBtn = barElement.querySelector<HTMLButtonElement>("#bb-voice-cancel-btn");
    if (cancelBtn) {
      cancelBtn.title = words().voice.cancelRecording;
      cancelBtn.setAttribute("aria-label", words().voice.cancelRecording);
    }

    const canQueueSend = isTranscribing && globalVoiceSession.canQueueSend();
    const isSendQueued = canQueueSend && snapshot.sendingPending === true;
    const transcribingLabel = isSendQueued ? words().voice.transcribingAndSending : words().voice.transcribing;

    // Во время распознавания прячем волну и показываем спиннер рядом со статусом,
    // чтобы справа была полноценная кнопка отправки (особенно важно на мобильных).
    if (canvasElement) {
      canvasElement.style.display = isTranscribing ? "none" : "block";
    }
    if (spinnerElement) {
      spinnerElement.style.display = isTranscribing ? "flex" : "none";
      spinnerElement.style.color = isSendQueued ? "#10b981" : "var(--muted-foreground,#71717a)";
    }
    if (timerElement) {
      timerElement.style.flex = isTranscribing ? "1" : "0 0 auto";
      timerElement.style.minWidth = isTranscribing ? "0" : "";
      timerElement.style.fontFamily = isTranscribing ? "var(--font-sans,inherit)" : "monospace";
      timerElement.style.fontSize = isTranscribing ? "13px" : "12px";
      timerElement.style.fontWeight = isTranscribing ? "500" : "600";
    }
    if (barElement && barElement.parentElement !== document.body) {
      barElement.style.boxShadow = !isTranscribing
        ? "inset 0 0 0 1px rgba(239,68,68,0.45)"
        : isSendQueued
          ? "inset 0 0 0 1px rgba(16,185,129,0.45)"
          : "inset 0 0 0 1px var(--border,rgba(113,113,122,0.35))";
    }

    // Обновляем состояние кнопки подтверждения / отправки после распознавания
    if (confirmBtnElement) {
      confirmBtnElement.style.display = isTranscribing && !canQueueSend ? "none" : "flex";
      if (isTranscribing) {
        if (!canQueueSend) {
          confirmBtnElement.disabled = true;
          confirmBtnElement.removeAttribute("data-voice-send-btn");
        } else if (isSendQueued) {
          confirmBtnElement.disabled = true;
          confirmBtnElement.style.background = "#10b981";
          confirmBtnElement.style.color = "#ffffff";
          confirmBtnElement.style.opacity = "0.9";
          confirmBtnElement.style.cursor = "default";
          confirmBtnElement.innerHTML = CHECK_SVG;
          confirmBtnElement.setAttribute("aria-pressed", "true");
          confirmBtnElement.setAttribute("data-voice-send-btn", "queued");
          confirmBtnElement.title = transcribingLabel;
          confirmBtnElement.setAttribute("aria-label", transcribingLabel);
        } else {
          confirmBtnElement.disabled = false;
          confirmBtnElement.style.background = "var(--primary,#18181b)";
          confirmBtnElement.style.color = "var(--primary-foreground,#ffffff)";
          confirmBtnElement.style.opacity = "1";
          confirmBtnElement.style.cursor = "pointer";
          confirmBtnElement.innerHTML = SEND_SVG;
          confirmBtnElement.setAttribute("aria-pressed", "false");
          confirmBtnElement.setAttribute("data-voice-send-btn", "ready");
          confirmBtnElement.title = words().voice.sendAfterTranscription;
          confirmBtnElement.setAttribute("aria-label", words().voice.sendAfterTranscription);
        }
      } else {
        confirmBtnElement.disabled = false;
        confirmBtnElement.style.background = "#ef4444";
        confirmBtnElement.style.color = "#ffffff";
        confirmBtnElement.style.opacity = "1";
        confirmBtnElement.style.cursor = "pointer";
        confirmBtnElement.innerHTML = CHECK_SVG;
        confirmBtnElement.removeAttribute("aria-pressed");
        confirmBtnElement.removeAttribute("data-voice-send-btn");
        confirmBtnElement.title = words().voice.finishRecording;
        confirmBtnElement.setAttribute("aria-label", words().voice.finishRecording);
      }
    }

    // Обновляем таймер при необходимости
    if (timerElement) {
      const nextText = isTranscribing ? transcribingLabel : formatDuration(globalVoiceSession.getDurationMs());
      if (timerElement.textContent !== nextText) {
        timerElement.textContent = nextText;
      }
    }

    // Обновляем бейдж возврата без layout thrashing
    updateBadge(!isTargetVisible, targetTitle);

    // Размещение
    if (targetContainer) {
      if (floatingTimeoutId !== null) {
        clearTimeout(floatingTimeoutId);
        floatingTimeoutId = null;
      }
      if (barElement.parentElement !== targetContainer) {
        if (styledActionRow && styledActionRow !== targetContainer) {
          clearStyledActionRow();
        }
        barElement.style.cssText = `position:absolute;top:0;left:0;right:0;bottom:0;z-index:1000;background:var(--card,#ffffff);color:var(--card-foreground,#09090b);border-radius:inherit;display:flex;align-items:center;justify-content:space-between;padding:0 12px;gap:10px;box-shadow:inset 0 0 0 1px rgba(239,68,68,0.45);`;
        targetContainer.appendChild(barElement);
        updateCanvasDimensions();
        recordFixDiagnostic("bar-mounted", {
          containerId: targetContainer.id || null,
          isCompact,
          isTargetVisible,
        });
      }
      // Страховка на случай, если целевым контейнером остался actionRow в компактном виде
      if (isCompact && actionRow && targetContainer === actionRow) {
        actionRow.style.setProperty("left", "0", "important");
        actionRow.style.setProperty("right", "0", "important");
        actionRow.style.setProperty("width", "100%", "important");
        styledActionRow = actionRow;
      } else if (styledActionRow) {
        clearStyledActionRow();
      }
    } else {
      // При смене треда React может кратковременно перемонтировать actionRow.
      // Не прыгаем сразу в document.body, чтобы избежать мерцания и ресайза канваса.
      if (barElement.parentElement !== document.body && floatingTimeoutId === null) {
        floatingTimeoutId = window.setTimeout(() => {
          floatingTimeoutId = null;
          if (globalVoiceSession.getSnapshot().state === "idle") return;
          const freshResolved = resolveSessionPromptBox();
          const { targetContainer: freshTarget } = resolveBarParts(freshResolved.promptBox);

          if (freshTarget && barElement) {
            if (barElement.parentElement !== freshTarget) {
              barElement.style.cssText = `position:absolute;top:0;left:0;right:0;bottom:0;z-index:1000;background:var(--card,#ffffff);color:var(--card-foreground,#09090b);border-radius:inherit;display:flex;align-items:center;justify-content:space-between;padding:0 12px;gap:10px;box-shadow:inset 0 0 0 1px rgba(239,68,68,0.45);`;
              freshTarget.appendChild(barElement);
              updateCanvasDimensions();
            }
          } else if (barElement && barElement.parentElement !== document.body) {
            clearStyledActionRow();
            barElement.style.cssText = `position:fixed;bottom:24px;right:24px;z-index:99999;background:var(--card,#ffffff);color:var(--card-foreground,#09090b);border-radius:9999px;display:flex;align-items:center;justify-content:space-between;padding:4px 14px;gap:10px;box-shadow:0 10px 25px -5px rgba(0,0,0,0.3);border:1px solid rgba(239,68,68,0.4);min-width:260px;`;
            document.body.appendChild(barElement);
            updateCanvasDimensions();
          }
        }, 180);
      }
    }
  };

  // Анимация волны на Canvas с нулевым forced reflow
  const startCanvasWaveform = () => {
    if (animationFrameId !== null) return;

    const tick = () => {
      const snapshot = globalVoiceSession.getSnapshot();
      if (snapshot.state === "idle") {
        animationFrameId = null;
        return;
      }

      if (canvasElement && cssWidth > 0 && cssHeight > 0) {
        if (!cachedCtx) {
          cachedCtx = canvasElement.getContext("2d");
        }
        if (cachedCtx) {
          frameCount++;
          // Сэмплируем амплитуду каждые 2 кадра (30 FPS) для равномерного спокойного движения
          if (frameCount % 2 === 0) {
            const amp = snapshot.state === "recording" ? globalVoiceSession.getAudioAmplitude() : 0.05;
            bars.push(amp);
            if (bars.length > 500) {
              bars.shift();
            }
          }

          cachedCtx.clearRect(0, 0, cssWidth, cssHeight);

          const barCount = Math.max(1, Math.floor(cssWidth / BAR_PITCH));
          const midY = cssHeight / 2;
          const maxHalf = Math.max(0, (cssHeight * 0.85 - BAR_WIDTH) / 2);

          cachedCtx.lineCap = "round";
          cachedCtx.lineWidth = BAR_WIDTH;
          cachedCtx.strokeStyle = "#ef4444";
          cachedCtx.beginPath();

          const visibleCount = Math.min(bars.length, barCount);
          for (let i = 0; i < visibleCount; i++) {
            const barAmp = bars[bars.length - 1 - i] ?? 0;
            const cx = cssWidth - BAR_WIDTH / 2 - i * BAR_PITCH;
            if (cx + BAR_WIDTH < 0) break;
            const half = barAmp * maxHalf;
            cachedCtx.moveTo(cx, midY - half);
            cachedCtx.lineTo(cx, midY + half);
          }
          cachedCtx.stroke();
        }
      }

      // Обновление таймера раз в кадр (меняет DOM только раз в секунду)
      if (timerElement && snapshot.state === "recording") {
        const t = formatDuration(globalVoiceSession.getDurationMs());
        if (timerElement.textContent !== t) {
          timerElement.textContent = t;
        }
      }

      animationFrameId = requestAnimationFrame(tick);
    };

    animationFrameId = requestAnimationFrame(tick);
  };

  let lastSessionState: string = "idle";
  let lastTargetId: string = "";
  let lastSendingPending = false;

  const onSessionChange = () => {
    const snapshot = globalVoiceSession.getSnapshot();
    const targetId = `${snapshot.target?.kind}:${snapshot.target?.threadId ?? ""}:${snapshot.target?.threadTitle ?? ""}`;
    const sendingPending = snapshot.sendingPending === true;

    // Запускаем пересчёт DOM только при смене статуса сессии или целевого чата
    if (snapshot.state !== lastSessionState || targetId !== lastTargetId || sendingPending !== lastSendingPending) {
      lastSessionState = snapshot.state;
      lastTargetId = targetId;
      lastSendingPending = sendingPending;

      if (snapshot.state !== "idle") {
        if (syncIntervalId === null) {
          syncIntervalId = window.setInterval(syncBarPosition, 600);
        }
      } else {
        if (syncIntervalId !== null) {
          clearInterval(syncIntervalId);
          syncIntervalId = null;
        }
        if (pttState.mode === "latched") {
          pttState = createPttState();
          clearPttTimer();
        }
      }
      syncBarPosition();
      sessionKeys.notifySessionStateChanged();
      spaceDictation.notifySessionStateChanged();
    }
  };

  const onNavigation = () => {
    syncBarPosition();
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === "visible") {
      globalVoiceSession.resumeAudioContext();
      syncBarPosition();
      updateCanvasDimensions();
    }
  };

  window.addEventListener("popstate", onNavigation, { signal });
  window.addEventListener("hashchange", onNavigation, { signal });
  document.addEventListener("visibilitychange", onVisibilityChange, { signal });

  const origPushState = typeof window !== "undefined" ? window.history.pushState : null;
  const origReplaceState = typeof window !== "undefined" ? window.history.replaceState : null;

  if (origPushState && origReplaceState) {
    window.history.pushState = function (...args) {
      const res = origPushState.apply(this, args);
      onNavigation();
      return res;
    };
    window.history.replaceState = function (...args) {
      const res = origReplaceState.apply(this, args);
      onNavigation();
      return res;
    };
  }

  const unsubscribeSession = globalVoiceSession.subscribe(onSessionChange);
  const unsubscribeLanguage = subscribeFrontendLanguage(syncBarPosition);

  return () => {
    window.removeEventListener("pointerdown", handleMicTrigger, { capture: true });
    window.removeEventListener("click", handleMicTrigger, { capture: true });
    window.removeEventListener("keydown", onKeyDown, { capture: true });
    window.removeEventListener("keydown", onHotkeyDown, { capture: true });
    window.removeEventListener("keyup", onHotkeyUp, { capture: true });
    window.removeEventListener(HOTKEY_EVENT, onHotkeyConfig);
    window.removeEventListener(DICTATION_BEHAVIOR_EVENT, onBehaviorConfig);
    window.removeEventListener("blur", onWindowBlur);
    sessionKeys.dispose();
    spaceDictation.dispose();
    clearPttTimer();

    document.removeEventListener("pointerdown", handleMicTrigger, { capture: true });
    document.removeEventListener("click", handleMicTrigger, { capture: true });

    window.removeEventListener("popstate", onNavigation);
    window.removeEventListener("hashchange", onNavigation);
    document.removeEventListener("visibilitychange", onVisibilityChange);

    if (origPushState && typeof window !== "undefined") {
      window.history.pushState = origPushState;
    }
    if (origReplaceState && typeof window !== "undefined") {
      window.history.replaceState = origReplaceState;
    }

    unsubscribeSession();
    unsubscribeLanguage();
    stopObservingLanguage();
    if (promptBoxObserver) {
      promptBoxObserver.disconnect();
      promptBoxObserver = null;
      observedPromptBox = null;
    }
    clearStyledActionRow();
    if (barElement) {
      barElement.remove();
      barElement = null;
      cachedCtx = null;
    }
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (animationFrameId !== null) {
      cancelAnimationFrame(animationFrameId);
      animationFrameId = null;
    }
    if (syncIntervalId !== null) {
      clearInterval(syncIntervalId);
      syncIntervalId = null;
    }
    if (floatingTimeoutId !== null) {
      clearTimeout(floatingTimeoutId);
      floatingTimeoutId = null;
    }
  };
}
