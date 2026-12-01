---
title: Gotchas
type: gotchas
created: 2026-10-01
updated: 2026-11-14
status: active
confidence: medium
tags: [gotchas, operations, data]
sources:
  - src/frontend/global-voice-session.ts
  - src/frontend/composer-delivery.ts
  - server.ts
  - src/contract.ts
  - src/paths.ts
  - src/setup.ts
  - host.ts
  - src/model-store.ts
  - python/engines.py
  - src/download.ts
  - src/settings-store.ts
  - src/cloud.ts
  - src/ai-service-compat.ts
---
# Gotchas

TL;DR: The sharp edges are differences between browser and host timeouts, settings on the BB server versus secrets on the recognition host, and cleanup that runs only after successful recognition (`src/frontend/global-voice-session.ts:460-476`, `server.ts:204-245`, `host.ts:389-400`).

## Critical

### Recording retention can be disabled

**Problem:** `saveRecordings` defaults to true, but users can turn it off; audio then goes to a temporary directory and a failed recognition has no persisted audio recovery copy (`src/settings-store.ts:110`, `host.ts:419-428`).

**Risk:** A failed recognition cannot be retried from a retained recording when recording saving is disabled or when the recording write fails (`host.ts:165-177`, `host.ts:419-428`).

**Workaround:** Check the setting before relying on the recordings folder for recovery (`src/settings-store.ts:58`).

### Secrets and ordinary settings live on different machines

**Problem:** User settings are saved in BB server key-value storage, while provider secrets and runtime config are stored on the recognition host (`server.ts:170-180`, `src/paths.ts:8-22`).

**Risk:** Inspecting only the server's plugin data does not locate the host API keys or recordings (`server.ts:204-245`, `host.ts:455-472`).

**Workaround:** Resolve the configured recognition host before debugging config or key delivery (`server.ts:252-269`, `server.ts:835-871`).

## High

### Browser fallback can time out before host transcription

**Problem:** The fallback browser fetch aborts at 60 seconds, while server-to-host transcription is configured for 10 minutes (`src/frontend/global-voice-session.ts:460-476`, `server.ts:34-35`).

**Risk:** The browser can show a timeout while a longer host operation is still within its own timeout budget (`src/frontend/global-voice-session.ts:514-525`, `server.ts:520-557`).

**Workaround:** Distinguish browser fallback requests from BB's registered AI service path when investigating timeouts (`server.ts:559-583`).

### Recording pruning and history retention differ

**Problem:** `pruneRecordings` removes expired recording directories after a successful transcription (`host.ts:179-193`, `host.ts:389-400`), while `historyList` reads an append-only history JSONL (`host.ts:544-561`).

**Risk:** A history row can retain an `audioPath` after its recording directory has been removed (`host.ts:244-264`, `src/contract.ts:84-94`).

**Workaround:** Treat `audioPath` in history (`host.ts:244-264,389-397`) as a historical reference, because `pruneRecordings` deletes old directories separately (`host.ts:179-193`).

### Editing the draft during recognition cancels auto-send

**Problem:** `captureComposerDestination` snapshots the draft signature when recording starts, and `deliverToComposer` skips automatic submission if the draft changed before insertion (`src/frontend/composer-delivery.ts:16-23`, `src/frontend/composer-delivery.ts:58`).

**Risk:** Typing or adding an attachment while recording or recognition runs leaves the combined draft unsent even with `autoSend` enabled (`src/frontend/composer-delivery.ts:58-68`).

**Workaround:** Leave the captured composer draft unmodified until auto-send submits, or submit manually after insertion (`src/frontend/composer-delivery.ts:58-68`).

## Medium

### Local-engine UI support does not check CPU architecture

**Problem:** `localEnginesPossible` marks local engines supported whenever the reported platform is `"darwin"` (`server.ts:401-414`, `server.ts:831-833`), and `setupEngine` forwards the request without another platform check (`server.ts:465-474`). Meanwhile, the `ENGINE_REQUIREMENTS` comment for `whisper` (`mlx-whisper`) specifies Apple Silicon (`src/paths.ts:25-30`).

**Risk:** A `"darwin"` host with an unsupported CPU architecture appears supported for `whisper` even though `ENGINE_REQUIREMENTS` says Apple Silicon (`server.ts:831-833`, `src/paths.ts:25-30`).

**Workaround:** Select a recognition host with Apple Silicon for Whisper; verify GigaAM runtime support separately (`src/paths.ts:25-38`, `python/engines.py:85-108`).

### Model caches are outside plugin data

**Problem:** Whisper and GigaAM model caches are under the recognition user's home directory, while the Python virtual environments and recordings live under the plugin host data directory (`src/model-store.ts:10-19`, `src/paths.ts:8-22`).

**Risk:** Backing up or deleting only the plugin data directory does not include model weights (`src/model-store.ts:43-75`).

**Workaround:** Use the plugin model list and delete operation to inspect/manage model caches (`host.ts:610-629`).

### One invalid setting patch rejects all fields in that patch

**Problem:** `sanitizePatch` first filters unknown keys, then validates the remaining object as one partial schema; any invalid included value returns `{}` (`src/settings-store.ts:157-166`).

**Risk:** A mixed valid/invalid update is not partially applied (`server.ts:489-509`).

**Workaround:** Send one validated setting at a time from CLI config or correct all fields before saving the page patch (`server.ts:672-699`).

## Low

### Engine setup readiness does not mean the model is downloaded

**Problem:** Local setup installs Python packages and returns ready; the source says the model is downloaded on first transcription (`src/setup.ts:106-126`). Local readiness checks package imports, while model size is reported separately (`src/setup.ts:132-156`, `host.ts:508-525`).

**Risk:** The first dictation can include model download time even when engine status says ready (`host.ts:348-366`, `src/download.ts:16-34`).

**Workaround:** Download the model before a dictation session with `bb voice-input download` (`server.ts:701-716`).

### Local engine setup needs system tools

**Problem:** Setup locates Python 3 and ffmpeg on the host and returns an explicit failure when either is absent (`src/setup.ts:26-61`, `src/setup.ts:82-100`).

**Risk:** Installing the plugin package alone does not install these operating-system tools (`src/setup.ts:1-4`).

**Workaround:** Install Python and ffmpeg on the recognition machine before running local engine setup (`src/setup.ts:82-100`).

### Compatibility registration tries multiple declarations

**Problem:** AI-service registration attempts declarations with `kinds` plus `transcribe`, then `transcribe` only, then legacy `kinds` only (`src/ai-service-compat.ts:1-28`).

**Risk:** A plugin load failure after all attempts means no declaration shape was accepted (`src/ai-service-compat.ts:18-28`).

**Workaround:** Keep the SDK compatibility adapter when changing service registration (`server.ts:559-583`).

### Cloud dictation without the recognition machine

**Problem:** Keys typed into the settings and keys read from an environment variable live on the recognition machine (`src/secret-store.ts`, `resolveKey` in `host.ts`).

**Risk:** With such a key, cloud dictation stops when that machine is offline.

**Workaround:** Link the engine key (and the AI-pass key) to Env Catalog. The server then reads it itself and runs cloud recognition and the AI pass on the BB server (`transcribeOnServer` and `serverConfig` in `server.ts`, shared code in `src/pipeline.ts`). Server-side runs keep no history or recordings.

<!-- lane-pilot:backlinks -->
## Referenced by

- [BB Voice Input — Overview](overview.md)
