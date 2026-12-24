import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import type { PluginComposerApi } from "@get-bb/plugin-sdk/app";
import { globalVoiceSession } from "../src/frontend/global-voice-session.ts";
import { manualImprovement } from "../src/frontend/manual-improvement.ts";
import { DEFAULT_DICTATION_BEHAVIOR, publishDictationBehavior } from "../src/frontend/dictation-behavior.ts";
import { mountVoiceInputInterceptor, startRecordingFromFocus } from "../src/frontend/voice-interceptor.ts";

class FakeMediaRecorder {
  static isTypeSupported() { return true; }
  state: "inactive" | "recording" = "inactive";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onerror: (() => void) | null = null;
  onstop: (() => void) | null = null;
  start() {
    this.state = "recording";
    this.ondataavailable?.({ data: new Blob(["fake-audio-bytes-123456"], { type: "audio/webm" }) });
  }
  stop() {
    this.state = "inactive";
    this.onstop?.();
  }
}

function setupMultiChatDom(t: TestContext, body: string, url = "https://bb.test/projects/proj_1/threads/thr_main") {
  const dom = new JSDOM(`<!doctype html><html lang='en'><body>${body}</body></html>`, {
    url,
    pretendToBeVisual: true,
  });
  const win = dom.window as unknown as Window & typeof globalThis;
  win.HTMLCanvasElement.prototype.getContext = () => null;

  const globals: Record<string, unknown> = {
    window: win,
    document: win.document,
    navigator: {
      mediaDevices: {
        getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
      },
    },
    Node: win.Node,
    NodeFilter: win.NodeFilter,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLTextAreaElement: win.HTMLTextAreaElement,
    MutationObserver: win.MutationObserver,
    MediaRecorder: FakeMediaRecorder,
    FileReader: win.FileReader,
    Blob: win.Blob,
    DOMException: win.DOMException,
    Event: win.Event,
    MouseEvent: win.MouseEvent,
    KeyboardEvent: win.KeyboardEvent,
    CustomEvent: win.CustomEvent,
    StorageEvent: win.StorageEvent,
    PopStateEvent: win.PopStateEvent,
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
    fetch: async () => new Response("{}", { headers: { "content-type": "application/json" } }),
  };

  const cleanups: Array<() => void> = [];
  t.after(() => {
    globalVoiceSession.cancelRecording();
    globalVoiceSession.setTranscribeFn(null);
    manualImprovement.dispose();
    for (const fn of cleanups.reverse()) fn();
    win.close();
  });

  for (const [key, value] of Object.entries(globals)) {
    const prev = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    cleanups.push(() => {
      if (prev) Object.defineProperty(globalThis, key, prev);
      else Reflect.deleteProperty(globalThis, key);
    });
  }

  return { win, doc: win.document, onCleanup: (fn: () => void) => cleanups.push(fn) };
}

function fakeComposer(key: string, threadId: string, initialText = "") {
  let draft = { text: initialText, mentions: [] as unknown[], attachments: [] as unknown[] };
  const sent: string[] = [];
  const composer = {
    key,
    scope: { kind: "thread", threadId },
    selection: { provider: "codex" },
    isSubmitting: false,
    isSubmittingBlocked: false,
    get draft() { return draft; },
    replace(fn: (d: typeof draft) => typeof draft) { draft = fn(draft); },
    async submit() { sent.push(draft.text); },
  } as unknown as PluginComposerApi;
  manualImprovement.register(composer);
  return { composer, sent, getDraft: () => draft.text };
}

const TWO_PANES_HTML = `
  <div id="left-pane">
    <div data-app-composer id="left-composer">
      <div data-promptbox data-promptbox-compact id="left-promptbox">
        <div data-promptbox-main id="left-main">
          <textarea id="left-editor"></textarea>
          <div data-promptbox-action-row id="left-actions">
            <button id="left-mic" data-promptbox-voice-trigger aria-label="Start voice input">mic</button>
          </div>
        </div>
      </div>
    </div>
  </div>
  <div id="right-pane">
    <div data-app-composer id="right-composer">
      <div data-promptbox id="right-promptbox">
        <div data-promptbox-main id="right-main">
          <textarea id="right-editor"></textarea>
          <div data-promptbox-action-row id="right-actions">
            <button id="right-mic" data-promptbox-voice-trigger aria-label="Start voice input">mic</button>
          </div>
        </div>
      </div>
    </div>
  </div>
`;

async function flushMicrotasks() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

test("clicking mic in expanded side-chat mounts recording bar in side-chat action row, not collapsed left chat", async (t) => {
  const { win, doc, onCleanup } = setupMultiChatDom(t, TWO_PANES_HTML);
  const left = fakeComposer("composer-main", "thr_main");
  const right = fakeComposer("composer-side", "thr_side");
  manualImprovement.bindRoot(left.composer.key, doc.getElementById("left-composer"));
  manualImprovement.bindRoot(right.composer.key, doc.getElementById("right-composer"));

  const dispose = mountVoiceInputInterceptor();
  onCleanup(dispose);

  const rightMic = doc.getElementById("right-mic")!;
  rightMic.dispatchEvent(new win.Event("pointerdown", { bubbles: true, cancelable: true }));
  await flushMicrotasks();

  const bar = doc.getElementById("bb-voice-active-bar");
  assert.ok(bar, "recording bar should be mounted");
  // The right side-chat is expanded, so bar must mount inside right-actions (NOT left-main or left-actions).
  assert.equal(bar.parentElement?.id, "right-actions");
  assert.equal(doc.getElementById("left-pane")!.contains(bar), false);

  // Side-chat is visible on screen even though URL is thr_main -> badge must stay hidden.
  const badge = doc.getElementById("bb-voice-badge");
  assert.ok(badge);
  assert.equal(badge.style.display, "none");
});

test("return badge stays hidden while side-chat is visible and appears only when side-chat leaves the screen", async (t) => {
  const { win, doc, onCleanup } = setupMultiChatDom(t, TWO_PANES_HTML);
  const left = fakeComposer("composer-main", "thr_main");
  const right = fakeComposer("composer-side", "thr_side");
  manualImprovement.bindRoot(left.composer.key, doc.getElementById("left-composer"));
  manualImprovement.bindRoot(right.composer.key, doc.getElementById("right-composer"));

  const dispose = mountVoiceInputInterceptor();
  onCleanup(dispose);

  doc.getElementById("right-mic")!.dispatchEvent(new win.Event("pointerdown", { bubbles: true, cancelable: true }));
  await flushMicrotasks();

  const badge = doc.getElementById("bb-voice-badge")!;
  assert.equal(badge.style.display, "none");

  // User closes the side-chat panel while recording is still active.
  doc.getElementById("right-pane")!.remove();
  win.dispatchEvent(new win.Event("popstate"));

  const bar = doc.getElementById("bb-voice-active-bar")!;
  assert.equal(doc.getElementById("left-pane")!.contains(bar), true);
  assert.equal(badge.style.display, "flex");
});

test("clicking mic in an unbound side-chat does not hijack the left main chat composer", async (t) => {
  const { win, doc, onCleanup } = setupMultiChatDom(t, TWO_PANES_HTML);
  let now = 20_000;
  t.mock.method(Date, "now", () => now);

  // Only the left main chat is bound via SDK; the right side-chat is unbound in DOM.
  const left = fakeComposer("composer-main", "thr_main", "main draft");
  manualImprovement.bindRoot(left.composer.key, doc.getElementById("left-composer"));

  const dispose = mountVoiceInputInterceptor();
  onCleanup(dispose);

  const rightEditor = doc.getElementById("right-editor") as HTMLTextAreaElement;
  rightEditor.value = "side draft";

  doc.getElementById("right-mic")!.dispatchEvent(new win.Event("pointerdown", { bubbles: true, cancelable: true }));
  await flushMicrotasks();

  // Recording bar must mount in the right pane where the user clicked.
  const bar = doc.getElementById("bb-voice-active-bar")!;
  assert.equal(bar.parentElement?.id, "right-actions");

  now += 1_000;
  await globalVoiceSession.stopAndTranscribe(async () => ({
    ok: true,
    text: "dictated in side chat",
    error: null,
  }));

  // Left main chat must remain untouched!
  assert.equal(left.getDraft(), "main draft");
  // Right unbound side-chat must receive the transcript.
  assert.match(rightEditor.value, /dictated in side chat/);
});

test("selectionchange updates caret in side-chat while recording even when URL belongs to main chat", async (t) => {
  const { win, doc, onCleanup } = setupMultiChatDom(t, TWO_PANES_HTML);
  let now = 30_000;
  t.mock.method(Date, "now", () => now);

  const left = fakeComposer("composer-main", "thr_main", "left text");
  const right = fakeComposer("composer-side", "thr_side", "Hello world");
  manualImprovement.bindRoot(left.composer.key, doc.getElementById("left-composer"));
  manualImprovement.bindRoot(right.composer.key, doc.getElementById("right-composer"));

  const rightEditor = doc.getElementById("right-editor") as HTMLTextAreaElement;
  rightEditor.value = "Hello world";
  rightEditor.setSelectionRange(11, 11);

  const dispose = mountVoiceInputInterceptor();
  onCleanup(dispose);

  doc.getElementById("right-mic")!.dispatchEvent(new win.Event("pointerdown", { bubbles: true, cancelable: true }));
  await flushMicrotasks();

  // Move caret inside the side-chat editor while recording, then blur before transcription finishes.
  rightEditor.focus();
  rightEditor.setSelectionRange(5, 5);
  doc.dispatchEvent(new win.Event("selectionchange"));
  rightEditor.blur();

  // Also move selection in the left chat — must NOT affect the side-chat's caret.
  const leftEditor = doc.getElementById("left-editor") as HTMLTextAreaElement;
  leftEditor.value = "left text";
  leftEditor.focus();
  leftEditor.setSelectionRange(0, 0);
  doc.dispatchEvent(new win.Event("selectionchange"));
  leftEditor.blur();

  now += 1_000;
  await globalVoiceSession.stopAndTranscribe(async () => ({
    ok: true,
    text: "there",
    error: null,
  }));

  assert.equal(left.getDraft(), "left text");
  assert.equal(right.getDraft(), "Hello there world");
});

test("compact right action row inline styles are cleaned up on idle without touching left pane", async (t) => {
  const { win, doc, onCleanup } = setupMultiChatDom(
    t,
    `
      <div id="left-pane">
        <div data-app-composer id="left-composer">
          <div data-promptbox id="left-promptbox">
            <div data-promptbox-action-row id="left-actions" style="left: 12px;">
              <button id="left-mic" data-promptbox-voice-trigger aria-label="Start voice input">mic</button>
            </div>
          </div>
        </div>
      </div>
      <div id="right-pane">
        <div data-app-composer id="right-composer">
          <div data-promptbox id="right-promptbox">
            <div data-promptbox-action-row id="right-actions" class="gap-0">
              <button id="right-mic" data-promptbox-voice-trigger aria-label="Start voice input">mic</button>
            </div>
          </div>
        </div>
      </div>
    `,
  );
  const left = fakeComposer("composer-main", "thr_main");
  const right = fakeComposer("composer-side", "thr_side");
  manualImprovement.bindRoot(left.composer.key, doc.getElementById("left-composer"));
  manualImprovement.bindRoot(right.composer.key, doc.getElementById("right-composer"));

  const dispose = mountVoiceInputInterceptor();
  onCleanup(dispose);

  // Trigger recording in right pane where compact fallback uses right-actions directly (no promptbox-main).
  // Give right-promptbox no promptbox-main and no promptbox element fallback? Wait: right-promptbox exists,
  // so bar mounts into right-promptbox when compact. Verify cleanup if actionRow was styled directly.
  const rightActions = doc.getElementById("right-actions")!;
  const leftActions = doc.getElementById("left-actions")!;
  doc.getElementById("right-mic")!.dispatchEvent(new win.Event("pointerdown", { bubbles: true, cancelable: true }));
  await flushMicrotasks();

  const bar = doc.getElementById("bb-voice-active-bar")!;
  assert.equal(doc.getElementById("right-pane")!.contains(bar), true);
  assert.equal(doc.getElementById("left-pane")!.contains(bar), false);

  globalVoiceSession.cancelRecording();
  assert.equal(doc.getElementById("bb-voice-active-bar"), null);
  assert.equal(leftActions.style.left, "12px");
  assert.equal(rightActions.style.width, "");
});

test("retrying a failed recording in side-chat mounts transcribing bar in side-chat, not main chat", async (t) => {
  const { win, doc, onCleanup } = setupMultiChatDom(t, TWO_PANES_HTML);
  let now = 40_000;
  t.mock.method(Date, "now", () => now);

  const left = fakeComposer("composer-main", "thr_main");
  const right = fakeComposer("composer-side", "thr_side");
  manualImprovement.bindRoot(left.composer.key, doc.getElementById("left-composer"));
  manualImprovement.bindRoot(right.composer.key, doc.getElementById("right-composer"));

  const dispose = mountVoiceInputInterceptor();
  onCleanup(dispose);

  doc.getElementById("right-mic")!.dispatchEvent(new win.Event("pointerdown", { bubbles: true, cancelable: true }));
  await flushMicrotasks();

  let resolveRetry!: (value: { ok: boolean; text: string; error: string | null }) => void;
  let markRetryStarted!: () => void;
  const retryStarted = new Promise<void>((resolve) => { markRetryStarted = resolve; });
  let attempts = 0;
  now += 1_000;
  await globalVoiceSession.stopAndTranscribe(async () => {
    attempts += 1;
    if (attempts === 1) return { ok: false, text: "", error: "offline" };
    markRetryStarted();
    return await new Promise((resolve) => { resolveRetry = resolve; });
  });

  const [failed] = globalVoiceSession.getFailedJobs();
  assert.ok(failed, "failed recording should be saved for retry");

  const retryPromise = globalVoiceSession.retryFailedTranscription(failed.id, right.composer);
  await retryStarted;

  const bar = doc.getElementById("bb-voice-active-bar");
  assert.ok(bar, "transcribing bar should appear during retry");
  assert.equal(bar.parentElement?.id, "right-actions");
  assert.equal(doc.getElementById("left-pane")!.contains(bar), false);

  resolveRetry({ ok: true, text: "retried side chat", error: null });
  await retryPromise;

  assert.equal(left.getDraft(), "");
  assert.equal(right.getDraft(), "retried side chat");
});

test("three open chats simultaneously (main + split + side-chat) mount bar and deliver to each clicked pane", async (t) => {
  const { win, doc, onCleanup } = setupMultiChatDom(
    t,
    `
      <div id="left-pane">
        <div data-app-composer id="left-composer">
          <div data-promptbox data-promptbox-compact id="left-promptbox">
            <div data-promptbox-main id="left-main">
              <textarea id="left-editor"></textarea>
              <div data-promptbox-action-row id="left-actions">
                <button id="left-mic" data-promptbox-voice-trigger aria-label="Start voice input">mic</button>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div id="middle-pane">
        <div data-app-composer id="middle-composer">
          <div data-promptbox id="middle-promptbox">
            <div data-promptbox-main id="middle-main">
              <textarea id="middle-editor"></textarea>
              <div data-promptbox-action-row id="middle-actions">
                <button id="middle-mic" data-promptbox-voice-trigger aria-label="Start voice input">mic</button>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div id="right-pane">
        <div data-app-composer id="right-composer">
          <div data-promptbox id="right-promptbox">
            <div data-promptbox-main id="right-main">
              <textarea id="right-editor"></textarea>
              <div data-promptbox-action-row id="right-actions">
                <button id="right-mic" data-promptbox-voice-trigger aria-label="Start voice input">mic</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `,
  );
  let now = 50_000;
  t.mock.method(Date, "now", () => now);

  const left = fakeComposer("composer-main", "thr_main");
  const middle = fakeComposer("composer-split", "thr_split");
  const right = fakeComposer("composer-side", "thr_side");
  manualImprovement.bindRoot(left.composer.key, doc.getElementById("left-composer"));
  manualImprovement.bindRoot(middle.composer.key, doc.getElementById("middle-composer"));
  manualImprovement.bindRoot(right.composer.key, doc.getElementById("right-composer"));

  const dispose = mountVoiceInputInterceptor();
  onCleanup(dispose);

  // 1. Dictate into middle split chat.
  doc.getElementById("middle-mic")!.dispatchEvent(new win.Event("pointerdown", { bubbles: true, cancelable: true }));
  await flushMicrotasks();
  assert.equal(doc.getElementById("bb-voice-active-bar")?.parentElement?.id, "middle-actions");
  assert.equal(doc.getElementById("bb-voice-badge")?.style.display, "none");

  now += 1_000;
  await globalVoiceSession.stopAndTranscribe(async () => ({ ok: true, text: "split message", error: null }));
  assert.equal(left.getDraft(), "");
  assert.equal(middle.getDraft(), "split message");
  assert.equal(right.getDraft(), "");

  // 2. Dictate into right side-chat.
  now += 500;
  doc.getElementById("right-mic")!.dispatchEvent(new win.Event("pointerdown", { bubbles: true, cancelable: true }));
  await flushMicrotasks();
  assert.equal(doc.getElementById("bb-voice-active-bar")?.parentElement?.id, "right-actions");
  assert.equal(doc.getElementById("bb-voice-badge")?.style.display, "none");

  now += 1_000;
  await globalVoiceSession.stopAndTranscribe(async () => ({ ok: true, text: "side message", error: null }));
  assert.equal(left.getDraft(), "");
  assert.equal(middle.getDraft(), "split message");
  assert.equal(right.getDraft(), "side message");
});

test("hotkey start from focused side-chat editor mounts recording bar in side-chat and delivers there", async (t) => {
  const { doc, onCleanup } = setupMultiChatDom(t, TWO_PANES_HTML);
  let now = 60_000;
  t.mock.method(Date, "now", () => now);

  const left = fakeComposer("composer-main", "thr_main");
  const right = fakeComposer("composer-side", "thr_side");
  manualImprovement.bindRoot(left.composer.key, doc.getElementById("left-composer"));
  manualImprovement.bindRoot(right.composer.key, doc.getElementById("right-composer"));

  const dispose = mountVoiceInputInterceptor();
  onCleanup(dispose);

  const rightEditor = doc.getElementById("right-editor") as HTMLTextAreaElement;
  rightEditor.focus();
  assert.equal(await startRecordingFromFocus(), true);

  assert.equal(doc.getElementById("bb-voice-active-bar")?.parentElement?.id, "right-actions");
  assert.equal(doc.getElementById("bb-voice-badge")?.style.display, "none");

  now += 1_000;
  await globalVoiceSession.stopAndTranscribe(async () => ({ ok: true, text: "hotkey side text", error: null }));
  assert.equal(left.getDraft(), "");
  assert.equal(right.getDraft(), "hotkey side text");
});

test("holding Space in focused side-chat editor mounts recording bar in side-chat and delivers on release", async (t) => {
  const { win, doc, onCleanup } = setupMultiChatDom(t, TWO_PANES_HTML);
  let now = 70_000;
  t.mock.method(Date, "now", () => now);

  const left = fakeComposer("composer-main", "thr_main");
  const right = fakeComposer("composer-side", "thr_side");
  const leftRoot = doc.getElementById("left-composer")!;
  const rightRoot = doc.getElementById("right-composer")!;
  leftRoot.getClientRects = () => [{ width: 300, height: 80 }] as unknown as DOMRectList;
  rightRoot.getClientRects = () => [{ width: 300, height: 80 }] as unknown as DOMRectList;
  manualImprovement.bindRoot(left.composer.key, leftRoot);
  manualImprovement.bindRoot(right.composer.key, rightRoot);

  let transcribeDone!: () => void;
  const transcribed = new Promise<void>((resolve) => { transcribeDone = resolve; });
  globalVoiceSession.setTranscribeFn(async () => {
    queueMicrotask(transcribeDone);
    return { ok: true, text: "space side text", error: null };
  });

  const dispose = mountVoiceInputInterceptor();
  onCleanup(dispose);

  publishDictationBehavior({
    ...DEFAULT_DICTATION_BEHAVIOR,
    holdSpace: true,
    spaceHoldDelayMs: 150,
  });

  const rightEditor = doc.getElementById("right-editor") as HTMLTextAreaElement;
  rightEditor.focus();
  rightEditor.dispatchEvent(new win.KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true, cancelable: true }));

  await new Promise((resolve) => setTimeout(resolve, 210));
  await flushMicrotasks();

  assert.equal(globalVoiceSession.getSnapshot().state, "recording");
  assert.equal(doc.getElementById("bb-voice-active-bar")?.parentElement?.id, "right-actions");
  assert.equal(doc.getElementById("bb-voice-badge")?.style.display, "none");

  now += 1_000;
  rightEditor.dispatchEvent(new win.KeyboardEvent("keyup", { key: " ", code: "Space", bubbles: true, cancelable: true }));
  await transcribed;
  await new Promise((resolve) => setTimeout(resolve, 40));

  assert.equal(left.getDraft(), "");
  assert.equal(right.getDraft(), "space side text");
});

test("when side-chat collapses on blur (actions unmount while banner stays mounted) and promptbox remounts, bar stays in side-chat and delivery succeeds", async (t) => {
  const { win, doc, onCleanup } = setupMultiChatDom(t, TWO_PANES_HTML);
  let now = 80_000;
  t.mock.method(Date, "now", () => now);

  const left = fakeComposer("composer-main", "thr_main");
  const rightRoot = doc.getElementById("right-composer")!;
  const leftRoot = doc.getElementById("left-composer")!;

  // Simulate BB's two slots on the same composer: Banner (always mounted) + Action (unmounts when compact on blur).
  let rightDraft = { text: "", mentions: [] as unknown[], attachments: [] as unknown[] };
  let actionMounted = true;
  const makeHandle = (isAction: boolean) => ({
    key: "composer-side",
    scope: { kind: "thread", threadId: "thr_side" },
    selection: { provider: "codex" },
    isSubmitting: false,
    isSubmittingBlocked: false,
    get draft() { return rightDraft; },
    replace(fn: (d: typeof rightDraft) => typeof rightDraft) {
      if (isAction && !actionMounted) throw new Error("This composer is no longer available.");
      rightDraft = fn(rightDraft);
    },
    async submit() {},
  }) as unknown as PluginComposerApi;

  const bannerHandle = makeHandle(false);
  const actionHandle = makeHandle(true);
  const unregisterBanner = manualImprovement.register(bannerHandle);
  const unbindBannerRoot = manualImprovement.bindRoot(bannerHandle.key, rightRoot);
  const unregisterAction = manualImprovement.register(actionHandle);
  const unbindActionRoot = manualImprovement.bindRoot(actionHandle.key, rightRoot);
  onCleanup(() => {
    unregisterBanner();
    unbindBannerRoot();
  });

  manualImprovement.bindRoot(left.composer.key, leftRoot);

  const dispose = mountVoiceInputInterceptor();
  onCleanup(dispose);

  // Start recording in expanded side-chat.
  doc.getElementById("right-mic")!.dispatchEvent(new win.Event("pointerdown", { bubbles: true, cancelable: true }));
  await flushMicrotasks();
  assert.equal(doc.getElementById("bb-voice-active-bar")?.parentElement?.id, "right-actions");

  // User switches to desktop -> BB collapses side-chat (data-promptbox-compact) and unmounts zl.Actions (ImprovementAction).
  actionMounted = false;
  unbindActionRoot();
  unregisterAction();

  // PromptBox inside right-composer collapses / remounts while right-composer shell stays mounted.
  const oldPromptBox = doc.getElementById("right-promptbox")!;
  const collapsedPromptBox = doc.createElement("div");
  collapsedPromptBox.id = "right-promptbox-collapsed";
  collapsedPromptBox.setAttribute("data-promptbox", "");
  collapsedPromptBox.setAttribute("data-promptbox-compact", "");
  collapsedPromptBox.innerHTML = `<div data-promptbox-main id="right-main-collapsed"><textarea id="right-editor-collapsed"></textarea><div data-promptbox-action-row id="right-actions-collapsed"></div></div>`;
  oldPromptBox.replaceWith(collapsedPromptBox);

  // Trigger sync (as visibilitychange / MutationObserver / interval does on switching back).
  win.dispatchEvent(new win.Event("popstate"));

  const bar = doc.getElementById("bb-voice-active-bar");
  assert.ok(bar, "recording bar should remain mounted");
  assert.equal(doc.getElementById("right-pane")!.contains(bar), true, "bar must stay in right side-chat, not jump to left pane");
  assert.equal(doc.getElementById("left-pane")!.contains(bar), false);
  assert.equal(doc.getElementById("bb-voice-badge")?.style.display, "none");

  // User clicks confirm checkmark -> transcript must insert into side-chat via live banner handle, not fail with destinationChanged.
  now += 1_000;
  await globalVoiceSession.stopAndTranscribe(async () => ({
    ok: true,
    text: "recorded while on desktop",
    error: null,
  }));

  assert.equal(left.getDraft(), "");
  assert.equal(rightDraft.text, "recorded while on desktop");
});

test("thread metadata refresh on window focus still inserts into side-chat draft without auto-sending", async (t) => {
  const { win, doc, onCleanup } = setupMultiChatDom(t, TWO_PANES_HTML);
  let now = 90_000;
  t.mock.method(Date, "now", () => now);

  const left = fakeComposer("composer-main", "thr_main");
  const right = fakeComposer("composer-side", "thr_side");
  manualImprovement.bindRoot(left.composer.key, doc.getElementById("left-composer"));
  manualImprovement.bindRoot(right.composer.key, doc.getElementById("right-composer"));

  const dispose = mountVoiceInputInterceptor();
  onCleanup(dispose);

  doc.getElementById("right-mic")!.dispatchEvent(new win.Event("pointerdown", { bubbles: true, cancelable: true }));
  await flushMicrotasks();

  // Simulate TanStack Query window-focus refetch updating thread composer selection metadata.
  Object.defineProperty(right.composer, "selection", {
    value: { provider: "codex", supportsServiceTier: true },
    configurable: true,
  });

  now += 1_000;
  await globalVoiceSession.stopAndTranscribe({
    forceSend: true,
    transcribeFn: async () => ({
      ok: true,
      text: "must not be lost on metadata refresh",
      error: null,
    }),
  });

  assert.equal(left.getDraft(), "");
  assert.equal(right.getDraft(), "must not be lost on metadata refresh");
  assert.deepEqual(right.sent, []);
});
