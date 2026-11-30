import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { mountSpaceAndEnterDictation } from "../src/frontend/space-hold.ts";

function setupDom(t: TestContext, options: { holdSpace?: boolean; enterDuringTranscription?: boolean; holdDelayMs?: number } = {}) {
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <div data-app-composer>
        <div data-promptbox>
          <textarea id="editor"></textarea>
        </div>
      </div>
    </body></html>`,
    { url: "https://bb.test/threads/thr_1" },
  );
  const { window } = dom;
  const { document } = window;
  const composerRoot = document.querySelector<HTMLElement>("[data-app-composer]")!;
  const editor = document.getElementById("editor") as HTMLTextAreaElement;

  for (const el of [composerRoot, editor]) {
    el.getClientRects = () => [{ width: 100, height: 30 } as DOMRect] as unknown as DOMRectList;
  }

  let state: "idle" | "recording" | "transcribing" | "error" = "idle";
  let holdSpace = options.holdSpace ?? true;
  let enterSends = options.sendOnEnterDuringTranscription ?? true;
  const events: string[] = [];
  let pendingStartResolve: ((ok: boolean) => void) | null = null;
  let asyncStart = false;

  const controller = mountSpaceAndEnterDictation({
    doc: document,
    win: window as unknown as Window,
    holdDelayMs: options.holdDelayMs ?? 35,
    holdSpaceEnabled: () => holdSpace,
    sendOnEnterDuringTranscription: () => enterSends,
    getSessionState: () => state,
    startRecording: async () => {
      events.push("start");
      if (asyncStart) {
        return await new Promise<boolean>((resolve) => {
          pendingStartResolve = (ok) => {
            if (ok) state = "recording";
            resolve(ok);
          };
        });
      }
      state = "recording";
      return true;
    },
    stopRecording: ({ forceSend } = {}) => {
      events.push(forceSend ? "stop:send" : "stop:draft");
      state = "transcribing";
    },
    requestSendAfterTranscription: () => {
      events.push("arm:send");
      return true;
    },
    cancelRecording: () => {
      events.push("cancel");
      state = "idle";
    },
    insertSpace: () => {
      events.push("space");
      editor.value += " ";
    },
    focusComposer: () => {
      events.push("focus");
      editor.focus();
    },
  });

  t.after(() => {
    controller.dispose();
    window.close();
  });

  const key = (type: "keydown" | "keyup", keyValue: string, target: EventTarget = editor, extra: Partial<KeyboardEventInit> = {}) => {
    const ev = new window.KeyboardEvent(type, {
      key: keyValue,
      code: keyValue === " " ? "Space" : keyValue,
      bubbles: true,
      cancelable: true,
      ...extra,
    });
    target.dispatchEvent(ev);
    return ev;
  };

  return {
    window,
    document,
    editor,
    composerRoot,
    events,
    controller,
    key,
    setState: (next: typeof state) => {
      state = next;
      controller.notifySessionStateChanged();
    },
    setAsyncStart: (enabled: boolean) => {
      asyncStart = enabled;
    },
    resolveStart: (ok: boolean) => {
      pendingStartResolve?.(ok);
      pendingStartResolve = null;
    },
    setFlags: (next: { holdSpace?: boolean; enterSends?: boolean }) => {
      if (next.holdSpace !== undefined) holdSpace = next.holdSpace;
      if (next.enterSends !== undefined) enterSends = next.enterSends;
    },
  };
}

test("short Space tap inserts a single space without starting dictation", async (t) => {
  const h = setupDom(t, { holdDelayMs: 60 });
  const down = h.key("keydown", " ");
  assert.equal(down.defaultPrevented, true);
  h.key("keyup", " ");
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(h.events, ["space"]);
  assert.equal(h.editor.value, " ");
});

test("rollover typing flushes space before the next character and does not double-insert on Space keyup", async (t) => {
  const h = setupDom(t, { holdDelayMs: 80 });
  h.editor.value = "hi";
  h.key("keydown", " ");
  const nextChar = h.key("keydown", "a");
  assert.equal(nextChar.defaultPrevented, false);
  assert.equal(h.editor.value, "hi ");
  h.editor.value += "a";
  h.key("keyup", " ");
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(h.events, ["space"]);
  assert.equal(h.editor.value, "hi a");
});

test("holding Space starts recording, suppresses silence stop, and releasing stops into draft", async (t) => {
  const h = setupDom(t, { holdDelayMs: 25 });
  h.key("keydown", " ");
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(h.controller.isHolding(), true);
  assert.deepEqual(h.events, ["start"]);
  h.key("keyup", " ");
  assert.equal(h.controller.isHolding(), false);
  assert.deepEqual(h.events, ["start", "stop:draft"]);
  h.document.body.focus();
  h.setState("idle");
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(h.events, ["start", "stop:draft", "focus"]);
});

test("Enter while holding Space stops recording and forces immediate send (including async mic start)", async (t) => {
  const h = setupDom(t, { holdDelayMs: 20 });
  h.setAsyncStart(true);
  h.key("keydown", " ");
  await new Promise((r) => setTimeout(r, 35));
  assert.deepEqual(h.events, ["start"]);
  const enterDown = h.key("keydown", "Enter");
  assert.equal(enterDown.defaultPrevented, true);
  h.key("keyup", " ");
  h.key("keyup", "Enter");
  // Mic permission finishes slightly after Enter + Space release: send must still win!
  h.resolveStart(true);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.events, ["start", "stop:send"]);
});

test("Enter during transcribing swallows Enter and arms send-after-transcription when enabled", async (t) => {
  const h = setupDom(t, { enterDuringTranscription: true });
  h.setState("transcribing");
  const enter = h.key("keydown", "Enter");
  assert.equal(enter.defaultPrevented, true);
  assert.deepEqual(h.events, ["arm:send"]);

  h.events.length = 0;
  h.setFlags({ enterSends: false });
  const enterDisabled = h.key("keydown", "Enter");
  assert.equal(enterDisabled.defaultPrevented, true);
  assert.deepEqual(h.events, []);
});

test("Escape cancels recording or transcription", async (t) => {
  const h = setupDom(t);
  h.setState("transcribing");
  const esc = h.key("keydown", "Escape");
  assert.equal(esc.defaultPrevented, true);
  assert.deepEqual(h.events, ["cancel"]);
});
