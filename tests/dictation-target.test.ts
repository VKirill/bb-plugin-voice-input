import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import type { PluginComposerApi } from "@get-bb/plugin-sdk/app";
import { manualImprovement } from "../src/frontend/manual-improvement.ts";
import { resolveCurrentVoiceTarget } from "../src/frontend/voice-interceptor.ts";

function composer(key: string, threadId: string, text = ""): PluginComposerApi {
  return {
    key,
    scope: { kind: "thread", threadId },
    selection: null,
    draft: { text, mentions: [], attachments: [] },
    isSubmitting: false,
    isSubmittingBlocked: false,
  } as unknown as PluginComposerApi;
}

function page(t: TestContext, body: string, url = "https://bb.test/projects/proj_1/threads/thr_open") {
  const dom = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, { url });
  const names = ["window", "document", "HTMLElement", "HTMLTextAreaElement", "HTMLInputElement", "Node", "NodeFilter"] as const;
  for (const name of names) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    const value = name === "window" ? dom.window : name === "document" ? dom.window.document : dom.window[name];
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  t.after(() => {
    manualImprovement.dispose();
    dom.window.close();
  });
  return dom.window.document;
}

test("getComposerForElement never falls back to an unrelated composer", (t) => {
  const doc = page(t, `
    <button id="outside">x</button>
    <div data-app-composer id="queued"><div data-promptbox><textarea id="queued-editor"></textarea></div></div>
    <div data-app-composer id="main"><div data-promptbox><textarea id="main-editor"></textarea></div></div>`);
  const main = composer("main", "thr_open");
  manualImprovement.register(main);
  manualImprovement.bindRoot("main", doc.getElementById("main"));

  assert.equal(manualImprovement.getComposerForElement(null), null);
  assert.equal(manualImprovement.getComposerForElement(doc.getElementById("outside")), null);
  assert.equal(manualImprovement.getComposerForElement(doc.getElementById("queued-editor")), null);
  assert.equal(manualImprovement.getComposerForElement(doc.getElementById("main-editor")), main);
});

test("resolveCurrentVoiceTarget never reads unrelated editors on the page", (t) => {
  page(t, `
    <textarea id="notes">SECRET NOTES</textarea>
    <div contenteditable="true">PRIVATE DOC</div>
    <div data-app-composer><div data-promptbox><textarea id="editor"></textarea></div></div>`);
  const target = resolveCurrentVoiceTarget();
  assert.equal(target.promptContext, undefined);
  assert.equal(target.threadId, "thr_open");
});

test("resolveCurrentVoiceTarget reads the target composer, not the first one on the page", (t) => {
  const doc = page(t, `
    <div data-app-composer id="first"><div data-promptbox><div class="tiptap ProseMirror" contenteditable="true">OTHER THREAD DRAFT</div></div></div>
    <div data-app-composer id="second"><div data-promptbox><div class="tiptap ProseMirror" contenteditable="true">own draft</div>
      <button data-promptbox-voice-trigger id="mic">mic</button></div></div>`);
  const second = composer("second", "thr_second", "own draft");
  manualImprovement.register(second);
  manualImprovement.bindRoot("second", doc.getElementById("second"));

  const target = resolveCurrentVoiceTarget(doc.getElementById("mic"));
  assert.equal(target.threadId, "thr_second");
  assert.equal(target.promptContext, "own draft");
});

test("without a root, a lone registered composer of another thread does not hijack the target", (t) => {
  page(t, `<div data-app-composer><div data-promptbox><textarea></textarea></div></div>`);
  manualImprovement.register(composer("side", "thr_side", "side draft"));
  const target = resolveCurrentVoiceTarget();
  assert.equal(target.threadId, "thr_open");
  assert.equal(target.projectId, "proj_1");
  assert.equal(target.promptContext, undefined);
});

test("a very long thread title is clipped to the server limit", (t) => {
  page(t, `<header><h1>${"Very long title ".repeat(60)}</h1></header>`);
  const target = resolveCurrentVoiceTarget();
  assert.ok((target.threadTitle ?? "").length <= 400, `length ${target.threadTitle?.length}`);
});
