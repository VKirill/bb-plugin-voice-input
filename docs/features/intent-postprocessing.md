---
title: Optional contextual editing and safe dictation
type: component
created: 2026-11-05
updated: 2026-11-14
status: active
confidence: medium
tags: [dictation, ai, composer]
sources:
  - src/frontend/manual-improvement.ts
  - src/frontend/improvement-actions.tsx
  - src/frontend/composer-delivery.ts
  - src/frontend/dictation-settings.ts
  - src/frontend/dictation-behavior.ts
  - src/frontend/recorder-lifecycle.ts
  - src/frontend/global-voice-session.ts
  - src/ai-pass.ts
  - src/ai-pass-prompts.ts
  - src/ai-pass-guard.ts
  - host.ts
  - server.ts
  - app.tsx
  - package.json
  - src/settings-store.ts
  - src/frontend/voice-interceptor.ts
  - src/contract.ts
---
# Optional contextual editing and safe dictation

TL;DR: Optional speaker-intent AI editing, manual composer `Improve / Undo` actions (`Mod+Shift+U`), RMS stop-on-silence, and draft-bound auto-send extend dictation while preserving existing defaults (`app.tsx:1096-1116`, `src/settings-store.ts:102-125`, `src/frontend/manual-improvement.ts:41-315`, `src/frontend/composer-delivery.ts:16-69`).

## Purpose

This capability requires **BB 0.48.1+ / Plugin SDK 0.6.104+** (`package.json:5-8`) and groups four opt-in enhancements: speaker-intent AI post-processing, on-demand fragment improvement inside BB composers, speech-armed silence auto-stop, and handle-verified auto-send (`src/ai-pass-prompts.ts:1-15`, `src/frontend/improvement-actions.tsx:47-88`, `src/frontend/dictation-behavior.ts:46-85`, `src/frontend/composer-delivery.ts:26-69`).

> [!IMPORTANT]
> Intent preservation is a model instruction, not a semantic guarantee (`src/ai-pass-prompts.ts:5-15`). Automatic sending is suppressed whenever enabled AI editing uses `manual` trigger or `intent` mode (`src/frontend/global-voice-session.ts:406,593-594`).

## How it works

1. On mount, `mountRecorderLifecycle` installs the interceptor and calls `loadDictationSettings` to cache server-confirmed AI configuration in memory (`src/frontend/recorder-lifecycle.ts:9-39`, `src/frontend/dictation-settings.ts:26-66`).
2. When dictation starts via `GlobalVoiceSession`, `captureComposerDestination` snapshots the matching composer handle, key, selection, serialized draft, and route, and stores a `recordingGeneration` token (`src/frontend/composer-delivery.ts:16-23`, `src/frontend/global-voice-session.ts:255-260`).
3. Every 200 ms, `checkSilence` feeds audio RMS into `silenceStep`; after 300 ms of speech above `Math.max(0.02, noiseFloor * 2.5)`, silence reaching `silenceStopSeconds` triggers `stopAndTranscribe` unless push-to-talk is actively holding (`src/frontend/dictation-behavior.ts:46-85`, `src/frontend/global-voice-session.ts:213-232`, `src/frontend/voice-interceptor.ts:291`).
4. On stop, `runTranscription` keeps `rawText` from STT, applies deterministic vocabulary repair and cleanup, and skips automatic AI editing when `aiPass.trigger === "manual"` (`host.ts:219-220,378-397`). In `intent` mode, `runAiPass` receives `rawText` rather than heuristically repaired text and bypasses `guardAiPass` (`host.ts:221-234`).
5. Back in the browser, `deliverToComposer` inserts into the captured composer handle via `composer.replace`, rebases following mentions, remembers the latest fragment bounds plus `rawText` in `ManualImprovement` when manual editing is enabled, and auto-submits only if the draft is unchanged (`src/frontend/composer-delivery.ts:26-69`, `src/frontend/global-voice-session.ts:512-513,590-595`).
6. In `thread` and `new-thread` composers, `ImprovementAction` (`MagicWand01Icon` at 16 px inside a `<span title={t.hint}>`) and `Mod+Shift+U` call `improveDictation` over the latest tracked fragment via `POST /api/v1/plugins/voice-input/rpc/improveText` (`app.tsx:1096-1106`, `src/frontend/improvement-actions.tsx:10-28,47-59`, `server.ts:527-534`).

## Modes

| Mode / option | Behavior | Limits and defaults | Evidence |
|---|---|---|---|
| `terms` (`aiPassTrigger: "automatic"`) | Existing default AI post-processing; sends cleanup output + vocabulary and applies `guardAiPass` (0.6 similarity threshold). | Enabled: `false`, trigger: `automatic`, mode: `terms`. | `src/settings-store.ts:102-104`, `host.ts:219-234`, `src/ai-pass-guard.ts:25-54` |
| `intent` (`aiPassTrigger: "automatic"`) | Restores names from pronunciation/context, strips disfluencies, resolves explicit self-corrections, preserves intent/numbers/negation using `DEFAULT_INTENT_PROMPT` or custom prompt. | Prompt max 8,000 characters; receives raw STT pre-repair without word guard. | `src/ai-pass-prompts.ts:1-15`, `src/ai-pass.ts:58-77`, `host.ts:221-234` |
| `aiPassTrigger: "manual"` | STT returns after deterministic cleanup without invoking the LLM; user triggers `Improve` or `Mod+Shift+U` on the latest dictated fragment only. | 40 s client abort (`improveDictation`); `host.ts` uses 30 s AI-pass timeout (`AI_PASS_TIMEOUT_MS`); tracking lives in memory only. | `src/frontend/improvement-actions.tsx:10-28`, `host.ts:65,219`, `src/frontend/manual-improvement.ts:41-55` |
| Concurrent edit preview (`Apply / Keep`) | If the tracked fragment changed while `improveText` was in flight (`revision !== entry.revision`), enters `preview` state inside `ImprovementBanner` so the user chooses Apply or Dismiss. | Same fragment unchanged applies immediately and records one-step `Undo`. | `src/frontend/manual-improvement.ts:227-264`, `src/frontend/improvement-actions.tsx:72-83` |
| Stop on silence (`silenceStopSeconds`) | Stops recording after post-speech silence reaches configured seconds. | UI presets `0`, `1`, `1.5`, `2`, `2.5`, `3`, `5` s (`0`–`10` s schema); `0` (off) by default. | `src/settings-store.ts:73,125`, `app.tsx:100-108`, `src/frontend/dictation-behavior.ts:67-85` |
| Auto-send (`autoSend`) | Automatically calls `composer.submit()` after `deliverToComposer` inserts text cleanly. | Default `false`; blocked if draft edited, route/composer changed, uploads pending, AI mode is `manual`/`intent`, or fallback draft storage used. | `src/settings-store.ts:72,124`, `src/frontend/composer-delivery.ts:58-68`, `src/frontend/global-voice-session.ts:406,601` |

## Business rules

- Existing settings keep their previous defaults: stop-on-silence and auto-send default to `false`/`0`, and enabled AI editing keeps `automatic` + `terms` (`src/settings-store.ts:102-125`).
- The AI request sends only the dictated fragment and vocabulary as JSON `{ vocabulary, transcript }` plus anti-injection `OUTPUT_RULES`; full composer drafts and chat history are not sent (`src/ai-pass.ts:33-35,75-78`, `src/frontend/manual-improvement.ts:228`).
- `ManualImprovement` tracks only the latest non-overlapping fragment per composer in memory: submitting (`composer.onSubmitted`), clearing the draft to whitespace, crossing the fragment boundary during manual typing, starting a new dictation (`clear(key)`), reloading the tab, or changing server AI settings clears tracking (`src/frontend/improvement-actions.tsx:41-43`, `src/frontend/composer-delivery.ts:46`, `src/frontend/manual-improvement.ts:182-204`, `src/frontend/dictation-settings.ts:37-52`).
- Fragments overlapping a composer mention (`item.from < to && item.to > from`) are rejected for manual improvement (`"mentions"` error), while mentions after the fragment are shifted cleanly (`src/frontend/manual-improvement.ts:222-226,286-291`).
- Inside `ImprovementBanner` (`src/frontend/improvement-actions.tsx:62-67`), compact composers (`compact`) render an extra inline `t.improve` button calling `improveDictation` while `entry.status === "idle"` (`src/frontend/improvement-actions.tsx:84-85`).
- Auto-send verifies `initialSignature === destination.draft` (including `text`, `mentions`, and `attachments`), composer key/selection, current route, `recordingGeneration`, `!composer.isSubmitting && !composer.isSubmittingBlocked`, and waits if an attachment upload is blocking before submitting (`src/frontend/composer-delivery.ts:14-68`).
- Changing the selected project/target on a new-thread composer between recording start and delivery causes `destination.selection !== JSON.stringify(composer.selection)` and rejects delivery with an error toast rather than inserting into the wrong destination (`src/frontend/composer-delivery.ts:22,33-52`, `src/frontend/global-voice-session.ts:596-599`).

## Public API

| Export / registration | Location | Purpose |
|---|---|---|
| `improveText` plugin & host RPC | `server.ts:158-161,527-534`, `src/contract.ts:211-214`, `host.ts:572-580` | Validate `text` (`1–50,000` chars) and run forced `postprocess(..., true)`. |
| `AI_PASS_MODES`, `AI_PASS_PROMPT_LIMIT`, `DEFAULT_INTENT_PROMPT` | `src/ai-pass-prompts.ts:1-15` | Mode enum, 8,000-character limit, and default English intent instructions. |
| `manualImprovement`, `ManualImprovement` | `src/frontend/manual-improvement.ts:41-315` | Per-composer fragment range tracking, rebasing, conflict preview, apply, and undo. |
| `ImprovementAction`, `ImprovementBanner`, `improveDictation` | `src/frontend/improvement-actions.tsx:10-88` | Composer toolbar action button (`MagicWand01Icon` + `title` tooltip), banner UI, and RPC caller. |
| `DictationBehavior`, `silenceStep` | `src/frontend/dictation-behavior.ts:5-85` | LocalStorage mirror for `autoSend`/`silenceStopSeconds` and adaptive silence detector. |
| `captureComposerDestination`, `deliverToComposer` | `src/frontend/composer-delivery.ts:16-69` | SDK composer handle capture, verified text/mention insertion, and guarded submission. |
| `mountRecorderLifecycle` | `src/frontend/recorder-lifecycle.ts:9-39` | App content-script hook keeping interceptor and AI settings initialized across remounts. |

## Gotchas

- `publishDictationSettings` accepts only confirmed server `settings` (`src/frontend/dictation-settings.ts:25-41`), called from `refresh` after the `state` RPC resolves (`app.tsx:484-487`) and on `state-changed` (`app.tsx:520-523`), ignoring unsaved optimistic form patches (`app.tsx:528-530`).
- Repeated live-preview inference during recording and native BB recorder selection are not implemented in this code (`src/frontend/global-voice-session.ts:442-514`).
- Browser-side silence detection depends on `AudioContext` + `AnalyserNode` availability and browser audio processing (`src/frontend/global-voice-session.ts:213-232,276-299`).

## Failures

- In automatic mode, `postprocess` catches HTTP errors, `<think>`-only outputs, or truncated completions (`finish_reason` `length`/`content_filter`) and falls back to deterministic cleanup (`host.ts:235-239`, `src/ai-pass.ts:83-95,114-117`).
- In manual mode, `postprocess` throws when `requireAiPass` is true and AI configuration is missing or the pass fails (`host.ts:196-205,236`), and `improveText` returns `{ ok: false, error }` (`host.ts:572-580`). On the client, `ManualImprovement.improve` captures `"mentions"`, `"empty"`, or request errors into `entry.error` without replacing the draft (`src/frontend/manual-improvement.ts:218-248`), and `ImprovementBanner` displays `entry.error` (`src/frontend/improvement-actions.tsx:62-71`).
- If `deliverToComposer` skips `autoSend` (draft edited, timeout, AI mode `manual`/`intent`, or missing handle), any inserted text remains safely in the composer draft (`src/frontend/composer-delivery.ts:58-68`, `src/frontend/global-voice-session.ts:587-686`).

<!-- lane-pilot:backlinks -->
## Referenced by

- [Architecture](../architecture.md)
- [Dictation](dictation.md)
- [Settings and engine management](settings-and-engine-management.md)
- [Transcription and text processing](transcription.md)
- [BB Voice Input — Overview](../overview.md)
