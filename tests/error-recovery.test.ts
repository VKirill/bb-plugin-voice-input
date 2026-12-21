import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import type { PluginComposerApi } from "@get-bb/plugin-sdk/app";
import { GlobalVoiceSession, globalVoiceSession } from "../src/frontend/global-voice-session.ts";
import { manualImprovement } from "../src/frontend/manual-improvement.ts";
import { mountVoiceInputInterceptor } from "../src/frontend/voice-interceptor.ts";
import { hasRecoveryCapacity } from "../src/modules/dictation/models/recovery.ts";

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

function setupDom(t: TestContext, body = "") {
  const dom = new JSDOM(`<!doctype html><html lang='en'><body>${body}</body></html>`, {
    url: "https://bb.test/threads/thr_err",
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
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    MutationObserver: win.MutationObserver,
    MediaRecorder: FakeMediaRecorder,
    FileReader: win.FileReader,
    Blob: win.Blob,
    DOMException: win.DOMException,
    CustomEvent: win.CustomEvent,
    StorageEvent: win.StorageEvent,
    PopStateEvent: win.PopStateEvent,
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
    fetch: async () => new Response("{}", { headers: { "content-type": "application/json" } }),
  };
  const cleanups: Array<() => void> = [];
  t.after(() => {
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

function fakeComposer(threadId: string) {
  let draft = { text: "", mentions: [] as unknown[], attachments: [] as unknown[] };
  const sent: string[] = [];
  const composer = {
    key: `composer-${threadId}`,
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

const target = { kind: "thread", threadId: "thr_err", originPath: "/threads/thr_err" } as const;

function testRecording(t: TestContext, session: GlobalVoiceSession, composer?: PluginComposerApi) {
  let now = 10_000;
  t.mock.method(Date, "now", () => now);
  return async () => {
    assert.equal(await session.startRecording(target, composer), true);
    now += 1_000;
  };
}

test("retry inserts but does not send when draft or selection changed since recording", async (t) => {
  setupDom(t);
  const { composer, sent, getDraft } = fakeComposer("thr_err");
  const session = new GlobalVoiceSession();
  const start = testRecording(t, session, composer);
  await start();
  let attempts = 0;
  await session.stopAndTranscribe({
    forceSend: true,
    transcribeFn: async () => ++attempts === 1 ? { ok: false, text: "", error: "offline" }
      : { ok: true, text: "transcript", error: null },
  });
  const [failed] = session.getFailedJobs();
  assert.ok(failed);
  composer.replace((draft) => ({ ...draft, text: "new draft" }));
  Object.defineProperty(composer, "selection", { value: { provider: "changed" } });
  assert.equal(await session.retryFailedTranscription(failed.id, composer), true);
  assert.match(getDraft(), /new draft.*transcript/);
  assert.deepEqual(sent, []);
});

test("cancel only discards the active recording, not saved clips", async (t) => {
  setupDom(t);
  const session = new GlobalVoiceSession();
  const start = testRecording(t, session);
  await start();
  await session.stopAndTranscribe(async () => ({ ok: false, text: "", error: "offline" }));
  const [failed] = session.getFailedJobs();
  assert.ok(failed);
  await start();
  session.cancelRecording();
  assert.deepEqual(session.getFailedJobs().map(({ id }) => id), [failed.id]);
});

test("rejected submit leaves the transcript in the draft without creating a transcription retry", async (t) => {
  setupDom(t);
  const { composer, getDraft } = fakeComposer("thr_err");
  t.mock.method(composer, "submit", async () => { throw new Error("Send failed"); });
  const session = new GlobalVoiceSession();
  await testRecording(t, session, composer)();
  await session.stopAndTranscribe({ forceSend: true, transcribeFn: async () => ({ ok: true, text: "one transcript", error: null }) });
  assert.equal(getDraft(), "one transcript");
  assert.deepEqual(session.getFailedJobs(), []);

  await testRecording(t, session, composer)();
  let attempts = 0;
  await session.stopAndTranscribe({
    forceSend: true,
    transcribeFn: async () => ++attempts === 1 ? { ok: false, text: "", error: "offline" }
      : { ok: true, text: "second transcript", error: null },
  });
  assert.equal(await session.retryFailedTranscription(session.getFailedJobs()[0]!.id, composer), true);
  assert.match(getDraft(), /one transcript.*second transcript/);
  assert.deepEqual(session.getFailedJobs(), []);
});

test("retry cannot start again while the first result is being submitted", async (t) => {
  setupDom(t);
  const { composer, getDraft } = fakeComposer("thr_err");
  const session = new GlobalVoiceSession();
  let resolveSubmit!: () => void;
  let enteredSubmit!: () => void;
  const submitting = new Promise<void>((resolve) => { enteredSubmit = resolve; });
  const held = new Promise<void>((resolve) => { resolveSubmit = resolve; });
  t.mock.method(composer, "submit", () => { enteredSubmit(); return held; });
  await testRecording(t, session, composer)();
  let attempts = 0;
  await session.stopAndTranscribe({
    forceSend: true,
    transcribeFn: async () => ++attempts === 1 ? { ok: false, text: "", error: "offline" }
      : { ok: true, text: "once", error: null },
  });
  const id = session.getFailedJobs()[0]!.id;
  const retry = session.retryFailedTranscription(id, composer);
  await submitting;
  try {
    assert.equal(await session.retryFailedTranscription(id, composer), false);
    assert.equal(getDraft(), "once");
  } finally {
    resolveSubmit();
    await retry;
  }
});

test("recovery state does not retain RPC error details", async (t) => {
  setupDom(t);
  const session = new GlobalVoiceSession();
  await testRecording(t, session)();
  await session.stopAndTranscribe(async () => ({ ok: false, text: "", error: "PRIVATE_PROVIDER_DETAIL" }));
  assert.equal(session.getFailedJobs().length, 1);
  assert.doesNotMatch(JSON.stringify(session.getFailedJobs()), /PRIVATE_PROVIDER_DETAIL/);
});

test("recovery retains at most five recordings and never evicts an earlier clip silently", async (t) => {
  setupDom(t);
  const session = new GlobalVoiceSession();
  const start = testRecording(t, session);
  for (let n = 0; n < 6; n++) {
    await start();
    await session.stopAndTranscribe(async () => ({ ok: false, text: "", error: "offline" }));
  }
  assert.deepEqual(session.getFailedJobs().map(({ id }) => id), [1, 2, 3, 4, 5]);
});

test("recovery byte budget includes every retained recording", () => {
  const mb = 1024 * 1024;
  assert.equal(hasRecoveryCapacity([{ sizeBytes: 16 * mb }], 8 * mb), true);
  assert.equal(hasRecoveryCapacity([{ sizeBytes: 16 * mb }], 8 * mb + 1), false);
  assert.equal(hasRecoveryCapacity([], 25 * mb), false);
});

test("native Send in a different composer remains untouched", (t) => {
  const { doc, win, onCleanup } = setupDom(t, `
    <div data-app-composer id="source"><div data-promptbox><div data-promptbox-action-row><button type="button" data-promptbox-send>Send</button></div></div></div>
    <div data-app-composer id="other"><div data-promptbox><div data-promptbox-action-row><button type="button" data-promptbox-send>Send</button></div></div></div>
  `);
  const source = fakeComposer("thr_err").composer;
  const other = fakeComposer("thr_other").composer;
  manualImprovement.bindRoot(source.key, doc.querySelector("#source"));
  manualImprovement.bindRoot(other.key, doc.querySelector("#other"));
  const controller = new win.AbortController();
  const dispose = mountVoiceInputInterceptor({ signal: controller.signal });
  onCleanup(() => { globalVoiceSession.cancelRecording(); controller.abort(); dispose(); });
  t.mock.method(globalVoiceSession, "getComposerKey", () => source.key);
  let requested = false;
  t.mock.method(globalVoiceSession, "requestSendAfterTranscription", () => { requested = true; return true; });
  const session = globalVoiceSession as unknown as { updateSnapshot(patch: object): void };
  session.updateSnapshot({ state: "transcribing", target });
  const click = new win.MouseEvent("click", { bubbles: true, cancelable: true });
  doc.querySelector("#other button")!.dispatchEvent(click);
  assert.equal(click.defaultPrevented, false);
  assert.equal(requested, false);
  const ownClick = new win.MouseEvent("click", { bubbles: true, cancelable: true });
  doc.querySelector("#source button")!.dispatchEvent(ownClick);
  assert.equal(ownClick.defaultPrevented, true);
  assert.equal(requested, true);
});

test("failed transcription preserves audio for retry and download, and retry succeeds with sendPending", async (t) => {
  setupDom(t);
  const { composer, sent, getDraft } = fakeComposer("thr_err");
  const session = new GlobalVoiceSession();

  let now = 10_000;
  t.mock.method(Date, "now", () => now);

  await session.startRecording({ kind: "thread", threadId: "thr_err", originPath: "/threads/thr_err" }, composer);
  now += 2_000;

  let attempts = 0;
  const transcribe = async (args: { audioBase64: string; filename: string }) => {
    attempts += 1;
    assert.ok(args.audioBase64.length > 0);
    if (attempts === 1) {
      return { ok: false, text: "", error: "Groq: HTTP 503 Service Unavailable" };
    }
    return { ok: true, text: "Hello from retry", error: null };
  };

  await session.stopAndTranscribe({ transcribeFn: transcribe, forceSend: true });

  const afterFail = session.getSnapshot();
  assert.equal(afterFail.state, "idle");
  assert.equal(afterFail.failedJobs.length, 1);
  const failed = afterFail.failedJobs[0]!;
  assert.equal(failed.reason, "failed");
  assert.equal(failed.durationMs, 2_000);
  assert.ok(failed.sizeBytes > 0);
  assert.equal(failed.sendPending, true);

  const retried = await session.retryFailedTranscription(failed.id, composer);
  assert.equal(retried, true);
  assert.equal(attempts, 2);
  assert.equal(session.getSnapshot().failedJobs.length, 0);
  assert.equal(getDraft(), "Hello from retry");
  assert.deepEqual(sent, ["Hello from retry"]);
});

test("downloadFailedTranscription triggers audio file download and keeps item until dismissed", async (t) => {
  const { doc } = setupDom(t);
  const { composer } = fakeComposer("thr_dl");
  const session = new GlobalVoiceSession();

  let now = 20_000;
  t.mock.method(Date, "now", () => now);

  await session.startRecording({ kind: "thread", threadId: "thr_dl", originPath: "/threads/thr_dl" }, composer);
  now += 1_500;
  await session.stopAndTranscribe({
    transcribeFn: async () => { throw new Error("Network disconnected"); },
  });

  const failed = session.getSnapshot().failedJobs[0];
  assert.ok(failed);
  assert.equal(failed.reason, "failed");

  let createdBlob: Blob | null = null;
  t.mock.method(URL, "createObjectURL", (blob: Blob) => {
    createdBlob = blob;
    return "blob:voice-test";
  });
  t.mock.method(URL, "revokeObjectURL", () => {});

  let clickedDownload = "";
  const origCreate = doc.createElement.bind(doc);
  t.mock.method(doc, "createElement", (tag: string) => {
    const el = origCreate(tag);
    if (tag === "a") {
      (el as HTMLAnchorElement).click = () => {
        clickedDownload = (el as HTMLAnchorElement).download;
      };
    }
    return el;
  });

  assert.equal(session.downloadFailedTranscription(failed.id), true);
  assert.ok(createdBlob);
  assert.match(clickedDownload, /^voice-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.webm$/);
  assert.equal(session.getSnapshot().failedJobs.length, 1);

  session.dismissFailedTranscription(failed.id);
  assert.equal(session.getSnapshot().failedJobs.length, 0);
});

test("tapping the Send button on the transcribing bar queues send-after-transcription", (t) => {
  const { doc, win, onCleanup } = setupDom(
    t,
    `<div data-promptbox data-promptbox-compact><div data-promptbox-main></div><div data-promptbox-action-row></div></div>`,
  );
  const controller = new win.AbortController();
  const dispose = mountVoiceInputInterceptor({ signal: controller.signal });
  const session = globalVoiceSession as unknown as { updateSnapshot(patch: object): void };
  onCleanup(() => {
    session.updateSnapshot({ state: "idle", target: null, sendingPending: false, failedJobs: [] });
    controller.abort();
    dispose();
  });

  let requested = false;
  t.mock.method(globalVoiceSession, "canQueueSend", () => true);
  t.mock.method(globalVoiceSession, "requestSendAfterTranscription", () => {
    requested = true;
    session.updateSnapshot({ sendingPending: true });
    return true;
  });

  session.updateSnapshot({ state: "transcribing", target: { kind: "thread", threadId: "thr_err" }, sendingPending: false });
  const sendBtn = doc.querySelector<HTMLButtonElement>('[data-voice-send-btn="ready"]');
  assert.ok(sendBtn, "Send button should be clickable while transcribing");
  assert.equal(sendBtn.disabled, false);

  sendBtn.dispatchEvent(new win.Event("pointerdown", { bubbles: true, cancelable: true }));
  assert.equal(requested, true);

  const queuedBtn = doc.querySelector<HTMLButtonElement>('[data-voice-send-btn="queued"]');
  assert.ok(queuedBtn, "Send button should transition to queued state");
  assert.equal(queuedBtn.disabled, true);
  assert.match(doc.querySelector("#bb-voice-active-bar")?.textContent ?? "", /Transcribing and sending/);
});
