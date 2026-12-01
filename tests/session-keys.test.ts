import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { mountActiveSessionKeys } from "../src/frontend/session-keys.ts";

function setupDom(t: TestContext, options: { enterDuringTranscription?: boolean } = {}) {
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <input id="search" type="text" />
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
  const searchInput = document.getElementById("search") as HTMLInputElement;

  for (const el of [composerRoot, editor, searchInput]) {
    el.getClientRects = () => [{ width: 100, height: 30 } as DOMRect] as unknown as DOMRectList;
  }

  let state: "idle" | "recording" | "transcribing" | "error" = "idle";
  let enterSends = options.enterDuringTranscription ?? true;
  const events: string[] = [];

  const controller = mountActiveSessionKeys({
    doc: document,
    win: window as unknown as Window,
    sendOnEnterDuringTranscription: () => enterSends,
    getSessionState: () => state,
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
    focusComposer: () => {
      events.push("focus");
      editor.focus();
    },
  });

  t.after(() => {
    controller.dispose();
    window.close();
  });

  const key = (type: "keydown" | "keyup", keyValue: string, target: EventTarget = editor) => {
    const ev = new window.KeyboardEvent(type, {
      key: keyValue,
      code: keyValue,
      bubbles: true,
      cancelable: true,
    });
    target.dispatchEvent(ev);
    return ev;
  };

  return {
    document,
    editor,
    searchInput,
    events,
    key,
    setState: (next: typeof state) => {
      state = next;
      controller.notifySessionStateChanged();
    },
    setEnterSends: (enabled: boolean) => {
      enterSends = enabled;
    },
  };
}

test("Enter during recording finishes recording into draft and refocuses composer once idle", async (t) => {
  const h = setupDom(t);
  h.setState("recording");
  const down = h.key("keydown", "Enter");
  assert.equal(down.defaultPrevented, true);
  h.key("keyup", "Enter");
  assert.deepEqual(h.events, ["stop:draft"]);

  h.document.body.focus();
  h.setState("idle");
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(h.events, ["stop:draft", "focus"]);
});

test("Enter during transcribing blocks premature draft send and arms send-after-transcription when enabled", (t) => {
  const h = setupDom(t, { enterDuringTranscription: true });
  h.setState("transcribing");
  const enter = h.key("keydown", "Enter");
  assert.equal(enter.defaultPrevented, true);
  h.key("keyup", "Enter");
  assert.deepEqual(h.events, ["arm:send"]);

  h.events.length = 0;
  h.setEnterSends(false);
  const enterDisabled = h.key("keydown", "Enter");
  assert.equal(enterDisabled.defaultPrevented, true);
  h.key("keyup", "Enter");
  assert.deepEqual(h.events, []);
});

test("Escape cancels recording or transcription, while non-composer inputs stay untouched", (t) => {
  const h = setupDom(t);
  h.setState("transcribing");

  const inSearch = h.key("keydown", "Enter", h.searchInput);
  assert.equal(inSearch.defaultPrevented, false);
  assert.deepEqual(h.events, []);

  const esc = h.key("keydown", "Escape");
  assert.equal(esc.defaultPrevented, true);
  assert.deepEqual(h.events, ["cancel"]);
});
