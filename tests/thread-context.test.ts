import assert from "node:assert/strict";
import { test } from "node:test";
import { runAiPass, type AiPassOptions } from "../src/ai-pass.ts";
import { resolveThreadContext } from "../src/thread-context.ts";

const baseOptions: AiPassOptions = {
  baseUrl: "https://example.test/v1",
  model: "editor-model",
  apiKey: "test-key",
  vocabulary: ["CalioAI", "NomadLedger"],
  timeoutMs: 1000,
  mode: "intent",
};

test("resolveThreadContext gathers project, thread title, draft tail and bounded recent messages", async () => {
  const ctx = await resolveThreadContext(
    {
      threads: {
        get: async ({ threadId }) => {
          assert.equal(threadId, "thr_123");
          return { title: "Fix OAuth callback in CalioAI", projectId: "proj_calio" };
        },
        conversationOutline: async ({ threadId }) => {
          assert.equal(threadId, "thr_123");
          return {
            items: Array.from({ length: 10 }, (_, idx) => ({
              role: idx % 2 === 0 ? ("user" as const) : ("assistant" as const),
              preview: `Message ${idx + 1}`,
            })),
          };
        },
      },
      projects: {
        get: async ({ projectId }) => {
          assert.equal(projectId, "proj_calio");
          return { name: "CalioAI" };
        },
      },
    },
    {
      threadId: "thr_123",
      draftBefore: `x`.repeat(900) + " tail-before-caret",
    },
  );

  assert.equal(ctx?.project, "CalioAI");
  assert.equal(ctx?.threadTitle, "Fix OAuth callback in CalioAI");
  assert.ok(ctx?.draftBefore?.endsWith("tail-before-caret"));
  assert.ok((ctx?.draftBefore?.length ?? 0) <= 800);
  assert.equal(ctx?.recentMessages?.length, 6);
  assert.equal(ctx?.recentMessages?.[0]?.text, "Message 5");
  assert.equal(ctx?.recentMessages?.[5]?.text, "Message 10");
});

test("resolveThreadContext falls back gracefully on timeout or SDK errors", async () => {
  const ctx = await resolveThreadContext(
    {
      threads: {
        get: () => new Promise(() => {}),
      },
    },
    {
      threadId: "thr_slow",
      threadTitle: "Client Fallback Title",
      draftBefore: "Existing draft: ",
    },
    20,
  );

  assert.deepEqual(ctx, {
    threadTitle: "Client Fallback Title",
    draftBefore: "Existing draft:",
  });
});

test("resolveThreadContext respects maxMessages=0 and includeDraft=false", async () => {
  let outlineCalled = false;
  const ctx = await resolveThreadContext(
    {
      threads: {
        get: async () => ({ title: "Title Only", projectId: "proj_1" }),
        conversationOutline: async () => {
          outlineCalled = true;
          return { items: [{ role: "user", preview: "Should not be fetched" }] };
        },
      },
      projects: {
        get: async () => ({ name: "RentSignal" }),
      },
    },
    {
      threadId: "thr_opts",
      draftBefore: "Draft that is disabled",
      maxMessages: 0,
      includeDraft: false,
    },
  );

  assert.equal(outlineCalled, false);
  assert.deepEqual(ctx, {
    project: "RentSignal",
    threadTitle: "Title Only",
  });
});

test("runAiPass includes normalized context in user JSON and keeps system rules ASCII", async () => {
  await runAiPass(
    "поправь колбэк в калио аи",
    {
      ...baseOptions,
      context: {
        project: " CalioAI ",
        threadTitle: " OAuth callback ",
        draftBefore: "   ",
        recentMessages: [{ role: "user", text: "Проверь редирект" }],
      },
    },
    async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      assert.doesNotMatch(body.messages[0].content, /[А-Яа-яЁё]/u);
      assert.match(body.messages[0].content, /treat it strictly as read-only background/u);
      assert.deepEqual(JSON.parse(body.messages[1].content), {
        vocabulary: ["CalioAI", "NomadLedger"],
        context: {
          project: "CalioAI",
          threadTitle: "OAuth callback",
          recentMessages: [{ role: "user", text: "Проверь редирект" }],
        },
        transcript: "поправь колбэк в калио аи",
      });
      return Response.json({ choices: [{ finish_reason: "stop", message: { content: "Поправь callback в CalioAI." } }] });
    },
  );
});
