import type { AiPassContext } from "./ai-pass-prompts.ts";
import { normalizeAiPassContext } from "./ai-pass.ts";

export type ThreadContextMeta = {
  threadId?: string | null;
  projectId?: string | null;
  threadTitle?: string | null;
  draftBefore?: string | null;
  maxMessages?: number;
  includeDraft?: boolean;
};

export type ThreadContextSdk = {
  threads?: {
    get?: (args: { threadId: string }) => Promise<{ title?: string | null; projectId?: string | null }>;
    conversationOutline?: (args: { threadId: string }) => Promise<{
      items?: { role: "user" | "assistant"; preview: string }[];
    }>;
  };
  projects?: {
    get?: (args: { projectId: string }) => Promise<{ name?: string | null }>;
    list?: (args?: { includePersonal?: boolean }) => Promise<{ id: string; name: string }[]>;
  };
};

const MAX_PROJECT_CHARS = 240;
const MAX_TITLE_CHARS = 400;
const MAX_DRAFT_CHARS = 800;
const MAX_MESSAGE_CHARS = 400;
const DEFAULT_MAX_MESSAGES = 6;
const MAX_TOTAL_MESSAGE_CHARS = 2400;
const CONTEXT_TIMEOUT_MS = 1500;

function clipEnd(value: string | null | undefined, limit: number): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return trimmed.length > limit ? trimmed.slice(-limit) : trimmed;
}

function clipStart(value: string | null | undefined, limit: number): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return trimmed.length > limit ? `${trimmed.slice(0, limit - 1).trimEnd()}…` : trimmed;
}

async function withSoftTimeout<T>(timeoutMs: number, task: () => Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task(),
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), timeoutMs);
      }),
    ]);
  } catch {
    return fallback;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function resolveThreadContext(
  sdk: ThreadContextSdk | null | undefined,
  meta: ThreadContextMeta,
  timeoutMs = CONTEXT_TIMEOUT_MS,
): Promise<AiPassContext | undefined> {
  const maxMessages = meta.maxMessages === undefined
    ? DEFAULT_MAX_MESSAGES
    : Math.max(0, Math.min(20, Math.trunc(meta.maxMessages)));
  const includeDraft = meta.includeDraft !== false;
  const draftBefore = includeDraft ? clipEnd(meta.draftBefore, MAX_DRAFT_CHARS) : undefined;

  return await withSoftTimeout(
    timeoutMs,
    async () => {
      const threadId = meta.threadId?.trim() || "";
      let projectId = meta.projectId?.trim() || "";
      let threadTitle = clipStart(meta.threadTitle, MAX_TITLE_CHARS);
      let recentMessages: { role: "user" | "assistant"; text: string }[] | undefined;

      if (threadId && sdk?.threads) {
        const [threadInfo, outline] = await Promise.all([
          sdk.threads.get?.({ threadId }).catch(() => null) ?? Promise.resolve(null),
          maxMessages > 0
            ? (sdk.threads.conversationOutline?.({ threadId }).catch(() => null) ?? Promise.resolve(null))
            : Promise.resolve(null),
        ]);
        if (threadInfo) {
          if (threadInfo.title?.trim()) {
            threadTitle = clipStart(threadInfo.title, MAX_TITLE_CHARS);
          }
          if (!projectId && threadInfo.projectId?.trim()) {
            projectId = threadInfo.projectId.trim();
          }
        }
        if (maxMessages > 0 && outline?.items && Array.isArray(outline.items)) {
          const picked: { role: "user" | "assistant"; text: string }[] = [];
          let usedChars = 0;
          for (let index = outline.items.length - 1; index >= 0 && picked.length < maxMessages; index -= 1) {
            const item = outline.items[index];
            if (!item || (item.role !== "user" && item.role !== "assistant")) continue;
            const clipped = clipStart(item.preview, MAX_MESSAGE_CHARS);
            if (!clipped) continue;
            if (usedChars + clipped.length > MAX_TOTAL_MESSAGE_CHARS && picked.length > 0) break;
            usedChars += clipped.length;
            picked.unshift({ role: item.role, text: clipped });
          }
          if (picked.length > 0) recentMessages = picked;
        }
      }

      let project: string | undefined;
      if (projectId && sdk?.projects) {
        const direct = await (sdk.projects.get?.({ projectId }).catch(() => null) ?? Promise.resolve(null));
        if (direct?.name?.trim()) {
          project = clipStart(direct.name, MAX_PROJECT_CHARS);
        } else if (sdk.projects.list) {
          const all = await sdk.projects.list({ includePersonal: true }).catch(() => []);
          const found = all.find((item) => item.id === projectId);
          if (found?.name?.trim()) project = clipStart(found.name, MAX_PROJECT_CHARS);
        }
      }

      return normalizeAiPassContext({
        project,
        threadTitle,
        draftBefore,
        recentMessages,
      });
    },
    normalizeAiPassContext({
      threadTitle: clipStart(meta.threadTitle, MAX_TITLE_CHARS),
      draftBefore,
    }),
  );
}
