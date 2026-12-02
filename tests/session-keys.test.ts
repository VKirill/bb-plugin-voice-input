import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { mountActiveSessionKeys } from "../src/frontend/session-keys.ts";

function setupDom(t: TestContext, options: { enterDuringTranscription?: boolean; otherBound?: boolean } = {}) {
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <input id="search" type="text" />
      <button id="sidebar-btn" type="button">Thread Row</button>
      <a id="link" href="/threads/thr_2">Other thread</a>
      <div data-app-composer>
        <div data-promptbox>
          <textarea id="editor"></textarea>
        </div>
      </div>
      <div data-app-composer id="other-composer">
        <div data-promptbox>
          <textarea id="other-editor"></textarea>
        </div>
      </div>
      <div id="bb-voice-active-bar"><button id="bb-voice-cancel-btn" type="button">Cancel</button></div>
    </body></html>`,
    { url: "https://bb.test/threads/thr_1" },
  );
  const { window } = dom;
  const { document } = window;
  const composerRoot = document.querySelector<HTMLElement>("[data-app-composer]")!;
  const editor = document.getElementById("editor") as HTMLTextAreaElement;
  const searchInput = document.getElementById("search") as HTMLInputElement;
  const otherEditor = document.getElementById("other-editor") as HTMLTextAreaElement;
  const otherRoot = document.getElementById("other-composer") as HTMLElement;
  const sidebarBtn = document.getElementById("sidebar-btn") as HTMLButtonElement;
  const link = document.getElementById("link") as HTMLAnchorElement;
  const cancelBtn = document.getElementById("bb-voice-cancel-btn") as HTMLButtonElement;

  for (const el of [composerRoot, editor, searchInput, otherEditor, otherRoot, sidebarBtn, link, cancelBtn]) {
    el.getClientRects = () => [{ width: 100, height: 30 } as DOMRect] as unknown as DOMRectList;
  }

  let state: "idle" | "recording" | "transcribing" | "error" = "idle";
  let enterSends = options.enterDuringTranscription ?? true;
  const events: string[] = [];

  const controller = mountActiveSessionKeys({
    doc: document,
    win: window as unknown as Window,
    sendOnEnterDuringTranscription: () => enterSends,
    // The other composer is unbound (queued message) unless it is a split-view thread.
    isBoundComposer: (root) => root === composerRoot || (options.otherBound === true && root === otherRoot),
    isSessionComposer: (root) => root === composerRoot,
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

  const key = (type: "keydown" | "keyup", keyValue: string, target: EventTarget = editor, extra: Partial<KeyboardEventInit> = {}) => {
    const ev = new window.KeyboardEvent(type, {
      key: keyValue,
      code: keyValue,
      bubbles: true,
      cancelable: true,
      ...extra,
    });
    target.dispatchEvent(ev);
    return ev;
  };

  return {
    document,
    editor,
    searchInput,
    otherEditor,
    sidebarBtn,
    link,
    cancelBtn,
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

});

test("with the setting off, Enter and Escape are never intercepted (keyboard behaves as before)", (t) => {
  const h = setupDom(t, { enterDuringTranscription: false });
  for (const state of ["recording", "transcribing"] as const) {
    h.setState(state);
    for (const keyName of ["Enter", "Escape"]) {
      const ev = h.key("keydown", keyName);
      assert.equal(ev.defaultPrevented, false, `${keyName} during ${state}`);
      h.key("keyup", keyName);
    }
    const onBody = h.key("keydown", "Enter", h.document.body);
    assert.equal(onBody.defaultPrevented, false);
  }
  assert.deepEqual(h.events, []);
});

test("buttons, links, the cancel button and other composers keep their own Enter/Escape", (t) => {
  const h = setupDom(t);
  for (const state of ["recording", "transcribing"] as const) {
    h.setState(state);
    for (const target of [h.sidebarBtn, h.link, h.cancelBtn, h.otherEditor, h.searchInput]) {
      for (const keyName of ["Enter", "Escape"]) {
        const ev = h.key("keydown", keyName, target);
        assert.equal(ev.defaultPrevented, false, `${keyName} on #${(target as HTMLElement).id} during ${state}`);
        h.key("keyup", keyName, target);
      }
    }
  }
  assert.deepEqual(h.events, []);
});

test("unfocused Enter (body) arms send only for the session composer", (t) => {
  const h = setupDom(t);
  h.setState("transcribing");
  const enter = h.key("keydown", "Enter", h.document.body);
  assert.equal(enter.defaultPrevented, true);
  h.key("keyup", "Enter", h.document.body);
  assert.deepEqual(h.events, ["arm:send"]);
});

test("a lost Enter keyup never swallows a later real Enter press", (t) => {
  const h = setupDom(t);
  h.setState("transcribing");
  const first = h.key("keydown", "Enter");
  assert.equal(first.defaultPrevented, true);
  // Autorepeat of the same physical press is still swallowed.
  const repeat = h.key("keydown", "Enter", h.editor, { repeat: true });
  assert.equal(repeat.defaultPrevented, true);
  // keyup is lost (e.g. Cmd held on macOS) and the session ends.
  h.setState("idle");
  const fresh = h.key("keydown", "Enter");
  assert.equal(fresh.defaultPrevented, false);
  const cmdEnter = h.key("keydown", "Enter", h.editor, { metaKey: true });
  assert.equal(cmdEnter.defaultPrevented, false);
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

test("unfocused Enter/Escape do nothing while two bound composers are visible", (t) => {
  const h = setupDom(t, { otherBound: true });
  h.setState("transcribing");
  for (const keyName of ["Enter", "Escape"]) {
    const ev = h.key("keydown", keyName, h.document.body);
    assert.equal(ev.defaultPrevented, false, keyName);
    h.key("keyup", keyName, h.document.body);
  }
  assert.deepEqual(h.events, []);
});

test("unfocused Enter does nothing when the last used composer is another visible one", (t) => {
  const h = setupDom(t);
  h.otherEditor.focus();
  h.otherEditor.blur();
  h.setState("transcribing");
  const ev = h.key("keydown", "Enter", h.document.body);
  assert.equal(ev.defaultPrevented, false);
  assert.deepEqual(h.events, []);
});
