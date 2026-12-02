import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { toast } from "sonner";
import type { PluginComposerApi } from "@get-bb/plugin-sdk/app";
import { GlobalVoiceSession, type TranscribeFunction } from "../src/frontend/global-voice-session.ts";
import { publishDictationSettings, resetDictationSettings } from "../src/frontend/dictation-settings.ts";
import { manualImprovement } from "../src/frontend/manual-improvement.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function stream() {
  const track = { stops: 0, stop() { this.stops += 1; } };
  return { track, getTracks: () => [track] };
}

function browser(t: TestContext, getUserMedia: () => Promise<ReturnType<typeof stream>> = async () => stream()) {
  let now = 1_000;
  const recorders: Recorder[] = [];
  class Recorder {
    static isTypeSupported() { return true; }
    state = "inactive";
    mimeType = "audio/webm;codecs=opus";
    stops = 0;
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    onerror: (() => void) | null = null;
    onstop: (() => void) | null = null;
    constructor() { recorders.push(this); }
    start() { this.state = "recording"; }
    emit(value: string) { this.ondataavailable?.({ data: new Blob([value]) }); }
    stop() {
      this.stops += 1;
      this.state = "inactive";
      this.emit("-final");
      this.onstop?.();
    }
  }
  class Reader {
    result = "";
    onloadend: (() => void) | null = null;
    onerror = null;
    readAsDataURL(blob: Blob) {
      void blob.arrayBuffer().then((bytes) => {
        this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString("base64")}`;
        this.onloadend?.();
      });
    }
  }
  const storage = new Map<string, string>();
  const globals: Record<string, unknown> = {
    MediaRecorder: Recorder,
    FileReader: Reader,
    navigator: { mediaDevices: { getUserMedia } },
    window: {
      setInterval: () => 1,
      clearInterval() {},
      location: { pathname: "/" },
      localStorage: { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) },
    },
    document: { visibilityState: "hidden", documentElement: { lang: "en" }, querySelector: () => null },
  };
  const session = new GlobalVoiceSession();
  t.after(() => session.cancelRecording());
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  t.mock.method(Date, "now", () => now);
  const payloads: Array<Parameters<TranscribeFunction>[0]> = [];
  session.setTranscribeFn(async (input) => {
    payloads.push(input);
    return { ok: false, text: "", error: null };
  });
  return { session, recorders, payloads, storage, advance: () => { now += 1_000; } };
}

test("dictation notification preferences are independent of each other and of draft delivery", async (t) => {
  const cases = [
    { settings: {}, success: 1, error: 1 },
    { settings: { showDictationConfirmation: false }, success: 0, error: 1 },
    { settings: { showDictationErrors: false }, success: 1, error: 0 },
    { settings: { showDictationConfirmation: false, showDictationErrors: false }, success: 0, error: 0 },
  ];
  for (const { settings, success, error } of cases) {
    await t.test(JSON.stringify(settings), async (t) => {
      const { session, storage, advance } = browser(t);
      t.after(resetDictationSettings);
      publishDictationSettings(settings);
      const confirmations = t.mock.method(toast, "success", () => {});
      const errors = t.mock.method(toast, "error", () => {});

      assert.equal(await session.startRecording({ kind: "new-thread" }), true);
      advance();
      await session.stopAndTranscribe(async () => ({ ok: true, text: "Проверка TypeScript", error: null }));
      const draftKey = "bb.promptbox.contents-draft-3";
      assert.equal(JSON.parse(storage.get(draftKey)!).text, "Проверка TypeScript");

      assert.equal(await session.startRecording({ kind: "new-thread" }), true);
      advance();
      await session.stopAndTranscribe(async () => ({ ok: false, text: "", error: "Recognition failed" }));
      assert.equal(JSON.parse(storage.get(draftKey)!).text, "Проверка TypeScript");
      assert.equal(session.getSnapshot().state, "idle");
      assert.equal(confirmations.mock.callCount(), success);
      assert.equal(errors.mock.callCount(), error);
    });
  }
});

test("cancel stops the recorder and microphone tracks", async (t) => {
  const audio = stream();
  const { session, recorders } = browser(t, async () => audio);
  assert.equal(await session.startRecording({ kind: "new-thread" }), true);
  session.cancelRecording();
  assert.equal(recorders[0]!.stops, 1);
  assert.equal(recorders[0]!.state, "inactive");
  assert.equal(recorders[0]!.ondataavailable, null);
  assert.equal(recorders[0]!.onerror, null);
  assert.equal(recorders[0]!.onstop, null);
  assert.equal(audio.track.stops, 1);
  assert.equal(session.getSnapshot().state, "idle");
});

test("late data from a cancelled recorder cannot contaminate the next recording", async (t) => {
  const { session, recorders, payloads, advance } = browser(t);
  await session.startRecording({ kind: "new-thread" });
  const oldData = recorders[0]!.ondataavailable!;
  session.cancelRecording();
  await session.startRecording({ kind: "new-thread" });
  oldData({ data: new Blob(["OLD-STREAM"]) });
  recorders[1]!.emit("WEBM-HEADER-new");
  advance();
  await session.stopAndTranscribe();
  assert.equal(Buffer.from(payloads[0]!.audioBase64, "base64").toString(), "WEBM-HEADER-new-final");
});

test("late data and error callbacks from a cancelled recorder cannot affect the next recording", async (t) => {
  const { session, recorders, payloads, advance } = browser(t);
  await session.startRecording({ kind: "new-thread" });
  const oldData = recorders[0]!.ondataavailable!;
  const oldError = recorders[0]!.onerror!;
  session.cancelRecording();
  await session.startRecording({ kind: "new-thread" });
  oldData({ data: new Blob(["OLD-STREAM"]) });
  oldError();
  assert.equal(session.getSnapshot().state, "recording");
  recorders[1]!.emit("WEBM-HEADER-new");
  advance();
  await session.stopAndTranscribe();
  assert.equal(payloads.length, 1);
  assert.equal(Buffer.from(payloads[0]!.audioBase64, "base64").toString(), "WEBM-HEADER-new-final");
});

test("cancelling pending microphone access releases its stream without starting an old recorder", async (t) => {
  const first = deferred<ReturnType<typeof stream>>();
  const second = deferred<ReturnType<typeof stream>>();
  const requests = [first, second];
  const { session, recorders } = browser(t, () => requests.shift()!.promise);
  const startOld = session.startRecording({ kind: "new-thread" });
  session.cancelRecording();
  const startNew = session.startRecording({ kind: "new-thread" });
  const oldStream = stream();
  first.resolve(oldStream);
  assert.equal(await startOld, false);
  assert.equal(oldStream.track.stops, 1);
  assert.equal(recorders.length, 0);
  second.resolve(stream());
  assert.equal(await startNew, true);
  assert.equal(recorders.length, 1);
  assert.equal(session.getSnapshot().state, "recording");
});

test("a rejected old microphone request does not stop a new recording", async (t) => {
  const first = deferred<ReturnType<typeof stream>>();
  let calls = 0;
  const { session, recorders } = browser(t, () => calls++ === 0 ? first.promise : Promise.resolve(stream()));
  const startOld = session.startRecording({ kind: "new-thread" });
  session.cancelRecording();
  assert.equal(await session.startRecording({ kind: "new-thread" }), true);
  first.reject(new Error("Old request failed"));
  assert.equal(await startOld, false);
  assert.equal(session.getSnapshot().state, "recording");
  assert.equal(recorders[0]!.state, "recording");
});

test("normal stop preserves the final audio chunk and isolates consecutive recordings", async (t) => {
  const { session, recorders, payloads, advance } = browser(t);
  for (let i = 0; i < 2; i += 1) {
    await session.startRecording({ kind: "new-thread" });
    recorders[i]!.emit(`WEBM-HEADER-${i}`);
    advance();
    await session.stopAndTranscribe();
    assert.equal(recorders[i]!.stops, 1);
    assert.equal(session.getSnapshot().state, "idle");
  }
  assert.deepEqual(payloads.map((input) => Buffer.from(input.audioBase64, "base64").toString()), [
    "WEBM-HEADER-0-final",
    "WEBM-HEADER-1-final",
  ]);
});

test("cancelled transcription results cannot reset a newer recording", async (t) => {
  const { session, recorders, advance } = browser(t);
  const result = deferred<{ ok: boolean; text: string; error: string | null }>();
  const requested = deferred<void>();
  session.setTranscribeFn(async () => {
    requested.resolve();
    return await result.promise;
  });
  await session.startRecording({ kind: "new-thread" });
  recorders[0]!.emit("WEBM-HEADER-old");
  advance();
  const transcribing = session.stopAndTranscribe();
  await requested.promise;
  session.cancelRecording();
  await session.startRecording({ kind: "new-thread" });
  result.resolve({ ok: false, text: "", error: null });
  await transcribing;
  assert.equal(session.getSnapshot().state, "recording");
  assert.equal(recorders[1]!.state, "recording");
});

test("a late transcription rejection cannot reset a newer recording", async (t) => {
  const { session, recorders, advance } = browser(t);
  const result = deferred<{ ok: boolean; text: string; error: string | null }>();
  const requested = deferred<void>();
  session.setTranscribeFn(async () => {
    requested.resolve();
    return await result.promise;
  });
  await session.startRecording({ kind: "new-thread" });
  recorders[0]!.emit("WEBM-HEADER-old");
  advance();
  const transcribing = session.stopAndTranscribe();
  await requested.promise;
  session.cancelRecording();
  await session.startRecording({ kind: "new-thread" });
  result.reject(new Error("Old transcription failed"));
  await transcribing;
  assert.equal(session.getSnapshot().state, "recording");
  assert.equal(recorders[1]!.state, "recording");
});

test("a late wake lock is released instead of replacing the next recording's lock", async (t) => {
  const { session } = browser(t);
  const first = deferred<{ release: () => Promise<void> }>();
  const second = deferred<{ release: () => Promise<void> }>();
  const locks = [first, second];
  Object.assign(navigator, { wakeLock: { request: () => locks.shift()!.promise } });
  Object.assign(document, { visibilityState: "visible" });
  await session.startRecording({ kind: "new-thread" });
  session.cancelRecording();
  await session.startRecording({ kind: "new-thread" });
  let oldReleases = 0;
  let newReleases = 0;
  second.resolve({ release: async () => { newReleases += 1; } });
  await second.promise;
  first.resolve({ release: async () => { oldReleases += 1; } });
  await first.promise;
  assert.equal(oldReleases, 1);
  assert.equal(newReleases, 0);
  session.cancelRecording();
  assert.equal(newReleases, 1);
});

test("forceSend and requestSendAfterTranscription submit even in intent AI mode, unless cancelled", async (t) => {
  const { session, recorders, advance } = browser(t);
  Object.assign(window, { location: { pathname: "/threads/thr_send", search: "", hash: "" } });
  publishDictationSettings({ aiPassEnabled: true, aiPassTrigger: "automatic", aiPassMode: "intent" });
  t.after(() => {
    resetDictationSettings();
    manualImprovement.dispose();
  });

  let draft = { text: "Prefix.", mentions: [], attachments: [] as any[] };
  const sent: string[] = [];
  const composer = {
    key: "composer-send",
    scope: { kind: "thread", threadId: "thr_send" },
    selection: null,
    get draft() { return draft; },
    isSubmitting: false,
    isSubmittingBlocked: false,
    replace(next: any) { draft = typeof next === "function" ? next(draft) : next; },
    async submit() { sent.push(draft.text); draft = { ...draft, text: "" }; },
  } as unknown as PluginComposerApi;
  manualImprovement.register(composer);

  // 1) requestSendAfterTranscription armed while transcription is in flight
  const inflight = deferred<{ ok: boolean; text: string; error: string | null }>();
  const startedReq = deferred<void>();
  session.setTranscribeFn(async () => {
    startedReq.resolve();
    return await inflight.promise;
  });

  await session.startRecording({ kind: "thread", threadId: "thr_send" }, composer);
  recorders[0]!.emit("WEBM-1");
  advance();
  const job1 = session.stopAndTranscribe();
  await startedReq.promise;
  assert.equal(session.getSnapshot().state, "transcribing");
  assert.equal(session.requestSendAfterTranscription(), true);
  assert.equal(session.getSnapshot().sendingPending, true);
  inflight.resolve({ ok: true, text: "готово", error: null });
  await job1;
  assert.deepEqual(sent, ["Prefix. готово"]);

  // 2) explicit forceSend: true (Enter while holding Space)
  session.setTranscribeFn(async () => ({ ok: true, text: "сразу отправь", error: null }));
  await session.startRecording({ kind: "thread", threadId: "thr_send" }, composer);
  recorders[1]!.emit("WEBM-2");
  advance();
  await session.stopAndTranscribe({ forceSend: true });
  assert.deepEqual(sent, ["Prefix. готово", "сразу отправь"]);
});

test("thread context fields are sent only when thread context actually applies", async (t) => {
  const { session, recorders, payloads, advance } = browser(t);
  t.mock.method(toast, "error", () => {});
  t.after(resetDictationSettings);
  const target = {
    kind: "thread" as const,
    threadId: "thr_ctx",
    projectId: "proj_ctx",
    threadTitle: "T".repeat(450),
    promptContext: "draft before",
  };
  const record = async () => {
    await session.startRecording(target);
    recorders.at(-1)!.emit("WEBM");
    advance();
    await session.stopAndTranscribe();
    return payloads.at(-1)!;
  };

  const cases = [
    { aiPassEnabled: true, aiPassMode: "intent", aiPassThreadContext: false },
    // terms mode never uses the context, so it must not be sent either
    { aiPassEnabled: true, aiPassMode: "terms", aiPassThreadContext: true },
    { aiPassEnabled: false, aiPassMode: "intent", aiPassThreadContext: true },
  ];
  for (const settings of cases) {
    publishDictationSettings(settings);
    const sent = await record();
    assert.equal(sent.threadTitle, undefined, JSON.stringify(settings));
    assert.equal(sent.threadId, undefined, JSON.stringify(settings));
    assert.equal(sent.projectId, undefined, JSON.stringify(settings));
  }

  publishDictationSettings({ aiPassEnabled: true, aiPassMode: "intent", aiPassThreadContext: true });
  const sent = await record();
  assert.equal(sent.threadId, "thr_ctx");
  assert.equal(sent.projectId, "proj_ctx");
  assert.ok(sent.threadTitle && sent.threadTitle.length <= 400, `title length ${sent.threadTitle?.length}`);
});

test("Enter during transcription does not promise a send when no composer was captured", async (t) => {
  const { session, recorders, advance } = browser(t);
  t.mock.method(toast, "error", () => {});
  const inflight = deferred<{ ok: boolean; text: string; error: string | null }>();
  const started = deferred<void>();
  session.setTranscribeFn(async () => { started.resolve(); return await inflight.promise; });
  await session.startRecording({ kind: "thread", threadId: "thr_none" });
  recorders[0]!.emit("WEBM");
  advance();
  const job = session.stopAndTranscribe();
  await started.promise;
  assert.equal(session.getComposerKey(), null);
  assert.equal(session.requestSendAfterTranscription(), false);
  assert.notEqual(session.getSnapshot().sendingPending, true);
  inflight.resolve({ ok: false, text: "", error: null });
  await job;
});

test("a forced send that cannot happen still leaves the fragment available to Improve", async (t) => {
  const { session, recorders, advance } = browser(t);
  Object.assign(window, { location: { pathname: "/threads/thr_track", search: "", hash: "" } });
  publishDictationSettings({ aiPassEnabled: true, aiPassTrigger: "manual", aiPassMode: "terms" });
  t.after(() => {
    resetDictationSettings();
    manualImprovement.dispose();
  });

  let draft = { text: "Prefix.", mentions: [], attachments: [] as any[] };
  const sent: string[] = [];
  const composer = {
    key: "composer-track",
    scope: { kind: "thread", threadId: "thr_track" },
    selection: null,
    get draft() { return draft; },
    isSubmitting: false,
    isSubmittingBlocked: false,
    replace(next: any) { draft = typeof next === "function" ? next(draft) : next; },
    async submit() { sent.push(draft.text); },
  } as unknown as PluginComposerApi;
  manualImprovement.register(composer);

  session.setTranscribeFn(async () => ({ ok: true, text: "готово", error: null }));
  await session.startRecording({ kind: "thread", threadId: "thr_track" }, composer);
  // The person edits the draft during recording, so the forced send must not happen.
  draft = { ...draft, text: "Prefix changed." };
  recorders[0]!.emit("WEBM");
  advance();
  await session.stopAndTranscribe({ forceSend: true });
  assert.deepEqual(sent, []);
  assert.equal(draft.text, "Prefix changed. готово");
  assert.ok(manualImprovement.get("composer-track"), "the inserted fragment is tracked for Improve");
});

test("the draft text is sent to the server only when the draft context is enabled", async (t) => {
  const { session, recorders, payloads, advance } = browser(t);
  t.mock.method(toast, "error", () => {});
  t.after(resetDictationSettings);
  const target = { kind: "thread" as const, threadId: "thr_draft", promptContext: "secret draft before cursor" };
  const record = async () => {
    await session.startRecording(target);
    recorders.at(-1)!.emit("WEBM");
    advance();
    await session.stopAndTranscribe();
    return payloads.at(-1)!;
  };

  for (const settings of [
    {},
    { aiPassEnabled: true, aiPassMode: "intent", aiPassThreadContext: true, aiPassContextDraft: false },
    { aiPassEnabled: true, aiPassMode: "terms", aiPassThreadContext: true },
  ]) {
    publishDictationSettings(settings);
    assert.equal((await record()).prompt ?? null, null, JSON.stringify(settings));
  }

  publishDictationSettings({ aiPassEnabled: true, aiPassMode: "intent", aiPassThreadContext: true });
  assert.equal((await record()).prompt, "secret draft before cursor");
});
