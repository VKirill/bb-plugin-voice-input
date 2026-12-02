import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { mountSpaceHoldDictation } from "../src/frontend/space-hold.ts";

function setupDom(
  t: TestContext,
  options: {
    holdSpace?: boolean;
    holdSpaceAnywhere?: boolean;
    spaceEnterSend?: boolean;
    holdDelayMs?: number;
    /** The second composer is a bound composer of another thread (split view). */
    sideBound?: boolean;
  } = {},
) {
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <input id="search" type="text" />
      <button id="sidebar-btn" type="button">Thread Row</button>
      <a id="link" href="/threads/thr_2">Other thread</a>
      <details><summary id="summary">Tool output</summary>body</details>
      <div id="tab" role="tab" tabindex="0">Files</div>
      <div id="note" contenteditable="true">Notes</div>
      <div data-app-composer>
        <textarea id="banner-field"></textarea>
        <div data-promptbox>
          <textarea id="editor"></textarea>
        </div>
      </div>
      <div data-app-composer id="queued-composer">
        <div data-promptbox>
          <textarea id="queued-editor"></textarea>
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
  const sidebarBtn = document.getElementById("sidebar-btn") as HTMLButtonElement;
  const queuedRoot = document.getElementById("queued-composer") as HTMLElement;
  const queuedEditor = document.getElementById("queued-editor") as HTMLTextAreaElement;
  const interactive = ["link", "summary", "tab", "note"].map((id) => document.getElementById(id) as HTMLElement);
  const bannerField = document.getElementById("banner-field") as HTMLTextAreaElement;

  for (const el of [composerRoot, editor, searchInput, sidebarBtn, queuedRoot, queuedEditor, bannerField, ...interactive]) {
    el.getClientRects = () => [{ width: 100, height: 30 } as DOMRect] as unknown as DOMRectList;
  }

  let state: "idle" | "recording" | "transcribing" | "error" = "idle";
  let holdSpace = options.holdSpace ?? true;
  let holdAnywhere = options.holdSpaceAnywhere ?? true;
  let spaceEnterSend = options.spaceEnterSend ?? true;
  const events: string[] = [];
  let pendingStartResolve: ((ok: boolean) => void) | null = null;
  let asyncStart = false;

  sidebarBtn.addEventListener("click", () => {
    events.push("sidebar-click");
  });

  const controller = mountSpaceHoldDictation({
    doc: document,
    win: window as unknown as Window,
    holdDelayMs: options.holdDelayMs ?? 35,
    holdSpaceEnabled: () => holdSpace,
    holdSpaceAnywhere: () => holdAnywhere,
    spaceEnterSend: () => spaceEnterSend,
    // Привязан к SDK-композеру только основной композер треда, не редактор очереди.
    // A bound composer of another thread can take focused dictation, never unfocused.
    canDictateInto: (root, unfocused) =>
      root === composerRoot || (options.sideBound === true && root === queuedRoot && !unfocused),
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
    searchInput,
    sidebarBtn,
    composerRoot,
    queuedEditor,
    bannerField,
    interactive,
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
    setFlags: (next: { holdSpace?: boolean; holdAnywhere?: boolean; spaceEnterSend?: boolean }) => {
      if (next.holdSpace !== undefined) holdSpace = next.holdSpace;
      if (next.holdAnywhere !== undefined) holdAnywhere = next.holdAnywhere;
      if (next.spaceEnterSend !== undefined) spaceEnterSend = next.spaceEnterSend;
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
  h.resolveStart(true);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.events, ["start", "stop:send"]);
});

test("Escape while holding Space cancels recording", async (t) => {
  const h = setupDom(t, { holdDelayMs: 20 });
  h.key("keydown", " ");
  await new Promise((r) => setTimeout(r, 35));
  const esc = h.key("keydown", "Escape");
  assert.equal(esc.defaultPrevented, true);
  h.key("keyup", " ");
  assert.deepEqual(h.events, ["start", "cancel"]);
});

test("holding Space when unfocused starts dictation without polluting draft on short tap or hijacking other inputs", async (t) => {
  const h = setupDom(t, { holdDelayMs: 25, holdSpaceAnywhere: true });

  // 1. Typing Space in another input (#search) is untouched
  const inSearch = h.key("keydown", " ", h.searchInput);
  assert.equal(inSearch.defaultPrevented, false);

  // 2. Short tap on document.body does NOT insert space into composer draft
  const shortDown = h.key("keydown", " ", h.document.body);
  assert.equal(shortDown.defaultPrevented, true);
  h.key("keyup", " ", h.document.body);
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(h.events, []);
  assert.equal(h.editor.value, "");

  // 3. Holding Space with nothing focused starts dictation into the current composer
  h.key("keydown", " ", h.document.body);
  await new Promise((r) => setTimeout(r, 45));
  assert.deepEqual(h.events, ["start"]);
  h.key("keyup", " ", h.document.body);
  assert.deepEqual(h.events, ["start", "stop:draft"]);

  // 4. Disabling holdSpaceAnywhere ignores unfocused Space
  h.events.length = 0;
  h.setState("idle");
  h.setFlags({ holdAnywhere: false });
  const ignored = h.key("keydown", " ", h.document.body);
  assert.equal(ignored.defaultPrevented, false);
});

test("spaceEnterSend=false finishes recording into draft instead of forcing send", async (t) => {
  const h = setupDom(t, { holdDelayMs: 20, spaceEnterSend: false });
  h.key("keydown", " ");
  await new Promise((r) => setTimeout(r, 35));
  h.key("keydown", "Enter");
  h.key("keyup", " ");
  h.key("keyup", "Enter");
  assert.deepEqual(h.events, ["start", "stop:draft"]);
});

test("Space on focused interactive elements keeps its native action and never starts dictation", async (t) => {
  const h = setupDom(t, { holdDelayMs: 20, holdSpaceAnywhere: true });
  for (const target of [h.sidebarBtn, ...h.interactive]) {
    target.focus();
    const down = h.key("keydown", " ", target);
    assert.equal(down.defaultPrevented, false, `Space on #${target.id}`);
    await new Promise((r) => setTimeout(r, 35));
    const up = h.key("keyup", " ", target);
    assert.equal(up.defaultPrevented, false, `Space keyup on #${target.id}`);
  }
  assert.deepEqual(h.events, []);
});

test("holdSpaceAnywhere is off unless the host turns it on", async (t) => {
  const h = setupDom(t, { holdDelayMs: 20 });
  h.setFlags({ holdAnywhere: undefined });
  const { mountSpaceHoldDictation: mount } = await import("../src/frontend/space-hold.ts");
  const events: string[] = [];
  const controller = mount({
    doc: h.document,
    win: h.window as unknown as Window,
    holdDelayMs: 20,
    holdSpaceEnabled: () => true,
    canDictateInto: () => true,
    getSessionState: () => "idle",
    startRecording: async () => { events.push("start"); return true; },
    stopRecording: () => {},
    cancelRecording: () => {},
    insertSpace: () => {},
    focusComposer: () => {},
  });
  t.after(() => controller.dispose());
  h.controller.dispose();
  const down = h.key("keydown", " ", h.document.body);
  assert.equal(down.defaultPrevented, false);
  await new Promise((r) => setTimeout(r, 35));
  assert.deepEqual(events, []);
});

test("Space in an editor that is not the thread composer (queued message) is left alone", async (t) => {
  const h = setupDom(t, { holdDelayMs: 20 });
  h.queuedEditor.focus();
  const down = h.key("keydown", " ", h.queuedEditor);
  assert.equal(down.defaultPrevented, false);
  await new Promise((r) => setTimeout(r, 35));
  h.key("keyup", " ", h.queuedEditor);
  assert.deepEqual(h.events, []);
});

test("Space keyup with a modifier (Option+Space gives a non-breaking key) still releases the hold", async (t) => {
  const h = setupDom(t, { holdDelayMs: 20 });
  h.key("keydown", " ");
  await new Promise((r) => setTimeout(r, 35));
  assert.deepEqual(h.events, ["start"]);
  h.key("keyup", " ", h.editor, { code: "Space", altKey: true });
  assert.deepEqual(h.events, ["start", "stop:draft"]);
  h.setState("idle");

  // The next ordinary tap types a space instead of being swallowed.
  h.events.length = 0;
  const down = h.key("keydown", " ");
  assert.equal(down.defaultPrevented, true);
  h.key("keyup", " ");
  assert.deepEqual(h.events, ["space"]);
});

test("a lost Space keyup is cleared when the page is hidden", async (t) => {
  const h = setupDom(t, { holdDelayMs: 20 });
  h.key("keydown", " ");
  await new Promise((r) => setTimeout(r, 35));
  assert.deepEqual(h.events, ["start"]);
  Object.defineProperty(h.document, "hidden", { value: true, configurable: true });
  h.document.dispatchEvent(new h.window.Event("visibilitychange"));
  Object.defineProperty(h.document, "hidden", { value: false, configurable: true });
  assert.deepEqual(h.events, ["start", "stop:draft"]);
  h.setState("idle");
  h.events.length = 0;
  h.key("keydown", " ");
  h.key("keyup", " ");
  assert.deepEqual(h.events, ["space"]);
});

test("a fresh Space press after a lost keyup is not swallowed", async (t) => {
  const h = setupDom(t, { holdDelayMs: 50 });
  h.editor.value = "hi";
  // Fast typing: the next key flushes the tap, then the Space keyup is lost.
  h.key("keydown", " ");
  h.key("keydown", "a");
  assert.deepEqual(h.events, ["space"]);
  // A new physical Space press in another field must reach that field.
  const inSearch = h.key("keydown", " ", h.searchInput);
  assert.equal(inSearch.defaultPrevented, false);
});

test("a fresh Space press while a hold lost its keyup finishes the recording instead of hanging", async (t) => {
  const h = setupDom(t, { holdDelayMs: 20 });
  h.key("keydown", " ");
  await new Promise((r) => setTimeout(r, 35));
  assert.deepEqual(h.events, ["start"]);
  // keyup lost; the user presses Space again.
  const again = h.key("keydown", " ");
  assert.equal(again.defaultPrevented, true);
  assert.deepEqual(h.events, ["start", "stop:draft"]);
  h.key("keyup", " ");
  assert.deepEqual(h.events, ["start", "stop:draft"]);
});

test("unfocused Space does nothing while two bound composers are visible (split view)", async (t) => {
  const h = setupDom(t, { holdDelayMs: 20, holdSpaceAnywhere: true, sideBound: true });
  const down = h.key("keydown", " ", h.document.body);
  assert.equal(down.defaultPrevented, false);
  await new Promise((r) => setTimeout(r, 35));
  h.key("keyup", " ", h.document.body);
  assert.deepEqual(h.events, []);
});

test("unfocused Space does nothing when the last used composer is another visible one", async (t) => {
  const h = setupDom(t, { holdDelayMs: 20, holdSpaceAnywhere: true });
  // The user worked in the queued-message editor, then clicked the message list.
  h.queuedEditor.focus();
  h.queuedEditor.blur();
  const down = h.key("keydown", " ", h.document.body);
  assert.equal(down.defaultPrevented, false);
  await new Promise((r) => setTimeout(r, 35));
  assert.deepEqual(h.events, []);
});

test("Space in a field of the composer banner (outside the promptbox) types normally", async (t) => {
  const h = setupDom(t, { holdDelayMs: 20, holdSpaceAnywhere: true });
  h.bannerField.focus();
  const down = h.key("keydown", " ", h.bannerField);
  assert.equal(down.defaultPrevented, false);
  await new Promise((r) => setTimeout(r, 35));
  h.key("keyup", " ", h.bannerField);
  assert.deepEqual(h.events, []);
});
