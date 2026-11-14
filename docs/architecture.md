---
title: Architecture
type: architecture
created: 2026-10-01
updated: 2026-11-14
status: active
confidence: high
tags: [architecture, runtime, bb-plugin]
sources:
  - server.ts
  - host.ts
  - app.tsx
  - src/contract.ts
  - src/settings-store.ts
  - src/secret-store.ts
  - src/host-contract.ts
  - src/ai-service-compat.ts
  - src/ai-pass.ts
  - src/ai-pass-prompts.ts
  - src/frontend/global-voice-session.ts
  - src/frontend/voice-interceptor.ts
  - src/frontend/composer-insert.ts
  - src/frontend/composer-delivery.ts
  - src/frontend/dictation-behavior.ts
  - src/frontend/dictation-settings.ts
  - src/frontend/manual-improvement.ts
  - src/frontend/improvement-actions.tsx
  - src/frontend/recorder-lifecycle.ts
  - src/cloud.ts
  - python/engines.py
  - src/paths.ts
  - python/voiced.py
  - package.json
  - scripts/embed-assets.mjs
  - src/daemon.ts
  - src/embedded-assets.generated.ts
  - src/frontend/hotkey.ts
---
# Architecture

TL;DR: The plugin server registers BB-facing RPC, CLI, and AI-service interfaces; the React app renders the settings page, composer actions, and content-script lifecycle; config is pushed to connected hosts, and BB host resolution selects the machine for each request (`server.ts:367-763`, `server.ts:252-269`, `server.ts:835-871`, `app.tsx:1096-1116`).

## System Context

BB routes voice-service requests and plugin-page calls into the plugin. The plugin server pushes configuration to every connected host; it resolves a host for each host RPC, and that host calls cloud APIs or local Python engines for transcription and AI post-processing (`server.ts:182-185`, `server.ts:252-269`, `server.ts:835-871`, `host.ts:278-400`, `host.ts:572-580`).

## Containers

```mermaid
C4Container
  title BB Voice Input runtime
  Person(user, "BB user", "Records speech and configures the plugin")
  Container(bb, "BB runtime", "BB Plugin SDK", "Loads plugin server and routes RPC")
  Container(ui, "Plugin settings UI", "React", "Edits settings and starts management actions")
  Container(server, "Plugin server", "TypeScript", "Registers AI service, RPC, CLI; forwards host calls")
  Container(host, "Recognition host", "Node.js", "Stores host data and dispatches transcription")
  Container(local, "Local engine daemon", "Python", "Loads Whisper or GigaAM over a Unix socket")
  ContainerDb(files, "Host files and model caches", "JSON, JSONL, files", "Config, keys, recordings, history, models")
  System_Ext(cloud, "Cloud transcription APIs", "Groq, OpenAI, Google")
  Rel(user, ui, "Uses")
  Rel(user, bb, "Selects voice service and CLI")
  Rel(ui, server, "Plugin RPC")
  Rel(bb, server, "AI service and CLI calls")
  Rel(server, host, "Host RPC and config push")
  Rel(host, local, "JSON lines over Unix socket")
  Rel(host, files, "Reads and writes")
  Rel(host, cloud, "HTTPS with audio and key")
```

The UI is the plugin app registered from `package.json`; BB invokes the plugin server and host entries separately (`package.json:9-21`). `hostContract` re-exports `managementContract`, and the plugin server registers `local-voice` with BB's AI-services API and forwards audio to `transcribeDirect` on the selected host (`src/host-contract.ts:1-4`, `server.ts:537-583`). The build script generates `EMBEDDED_ASSETS` from Python source; the host materializes its `.py` entries beside the engine environment before starting a daemon (`scripts/embed-assets.mjs:1-31`, `src/embedded-assets.generated.ts:3-7`, `src/daemon.ts:33-40`).

## Building Blocks

- **Plugin server** — `plugin()` in `server.ts` creates the host client and registers page RPC handlers, the `local-voice` AI service, and `voice-input` CLI commands (`server.ts:164-185`, `server.ts:367-763`).
- **Recognition host** — `host.ts` implements `hostContract` management, `transcribeDirect`, `transcribeFile`, and `improveText` handlers (`host.ts:449-648`).
- **Contracts and settings** — `src/contract.ts` defines engine IDs, shared configuration, and host RPC methods; `src/settings-store.ts` owns persisted settings validation and defaults. Browser hotkey conversion selects platform-specific fields, with separate Windows and non-Windows settings (`src/contract.ts:10-219`, `src/settings-store.ts:21-126`, `src/frontend/hotkey.ts:149-205`).
- **Browser dictation** — `src/frontend/` mounts the recorder lifecycle (`src/frontend/recorder-lifecycle.ts:9-39`), detects microphone and hotkey triggers (`src/frontend/voice-interceptor.ts:32-103`, `src/frontend/voice-interceptor.ts:196-284`), keeps recording state at page scope (`src/frontend/global-voice-session.ts:111-172`), delivers transcripts with optional auto-send (`src/frontend/composer-delivery.ts:16-69`, `src/frontend/composer-insert.ts:22-44`), and manages manual Improve/Undo (`src/frontend/manual-improvement.ts:41-108`, `src/frontend/improvement-actions.tsx:47-88`).
- **Local engines** — `python/voiced.py` serves JSON requests over a Unix socket using a thread per connection; `python/engines.py` implements Whisper and GigaAM (`python/voiced.py:1-9`, `python/voiced.py:137-180`, `python/engines.py:33-126`, `python/engines.py:225`).
- **Daemon lifecycle** — `src/daemon.ts` pings an engine socket, removes a stale path, materializes Python assets, starts a detached worker, and polls until the daemon answers. `stopDaemon` requests shutdown (`src/daemon.ts:91-176`).
- **Cloud engines** — `src/cloud.ts` calls OpenAI-compatible transcription APIs (clamping prompts to 896 characters and labeling errors by provider) and Google Gemini APIs (`src/cloud.ts:62-97`, `src/cloud.ts:106-161`).

## Key Flows

### Browser recording to BB draft

1. `mountRecorderLifecycle` installs `mountVoiceInputInterceptor` and cancels active sessions or clears manual tracking when confirmed AI settings change (`src/frontend/recorder-lifecycle.ts:9-39`).
2. `src/frontend/voice-interceptor.ts` identifies a composer microphone or configured hotkey and starts the singleton session (`src/frontend/voice-interceptor.ts:253-270`, `src/frontend/voice-interceptor.ts:340-360`).
3. `src/frontend/global-voice-session.ts` captures the target composer destination, requests microphone permission, records chunks, monitors optional post-speech silence, and encodes the completed blob as base64 (`src/frontend/global-voice-session.ts:250-393`, `src/frontend/global-voice-session.ts:436-453`).
4. The session calls the configured transcribe function or `POST /api/v1/plugins/voice-input/rpc/transcribeAudio`; the server forwards audio to `transcribeDirect` on the selected host (`src/frontend/global-voice-session.ts:456-484`, `server.ts:520-557`).
5. On success, `deliverToComposer` inserts through the captured composer handle and submits only if auto-send is enabled and the destination draft, route, and selection match; otherwise fallback delivery updates the live editor or BB draft in `localStorage` (`src/frontend/composer-delivery.ts:26-69`, `src/frontend/global-voice-session.ts:583-714`).

### Host transcription

1. The host loads its config and secret values, decodes audio, and persists a recording when configured (`host.ts:130-143`, `host.ts:414-428`).
2. `runTranscription` builds the recognition hint strictly from the vocabulary when enabled (`null` otherwise, ignoring caller prompts) and dispatches to a cloud API or local daemon (`host.ts:278-366`).
3. The host clears hint echoes, runs `postprocess` (deterministic vocabulary repair, cleanup, and automatic AI pass in `terms` or `intent` mode when enabled), appends history, and prunes old recording-day directories (`host.ts:196-242`, `host.ts:368-400`).
4. The result returns through host RPC to the plugin server and browser (`host.ts:563-570`, `server.ts:520-557`).

## Invariants

- API-key values are removed from server-pushed config and resolved from the host secret file or host environment (`server.ts:204-245`, `host.ts:130-143`).
- Only the selected local engine daemon remains active after config changes; changing engine or Whisper model stops stale local daemons (`host.ts:482-499`).
- One local Python daemon handles socket connections in separate threads so `ping` answers immediately while inference remains serialized behind `_lock` (`python/voiced.py:66-74`, `python/voiced.py:156-176`).
- `local-voice` is registered on `server.ts` via `registerCompatibleAiService` and routes audio through `transcribeDirect`; `hostContract` exposes plugin management and `improveText` rather than an SDK inference handler (`server.ts:537-583`, `src/host-contract.ts:1-4`, `src/contract.ts:97-219`).
- Settings patches are validated against known keys and their field schemas before storage (`src/settings-store.ts:157-166`, `server.ts:489-509`).

## Cross-cutting concerns

### Data and secrets

Server-side plugin settings live in BB key-value storage; host configuration, secrets, histories, recordings, Python environments, and sockets live under the host data directory (`server.ts:170-180`, `src/paths.ts:8-22`). Secret files are written with mode `0600` and chmod is applied even to pre-existing files (`src/secret-store.ts:36-53`). See [Data model](data-model.md).

### Errors and timeouts

The UI maps RPC failures to toasts and refreshes settings after failed saves (`app.tsx:489-557`). Server host calls set operation-specific timeouts for engine setup, model download, `improveText`, and transcription (`server.ts:33-37`, `server.ts:465-534`). The browser's fallback transcription RPC aborts after 60 seconds and manual improvement aborts after 40 seconds (`src/frontend/global-voice-session.ts:460-476`, `src/frontend/improvement-actions.tsx:14`).

### Compatibility

AI-service registration tries, in order, `kinds` plus `transcribe`, `transcribe` only, then legacy `kinds` only; it stops on the first successful registration and rethrows the final error if all attempts fail (`src/ai-service-compat.ts:1-28`).

## Related pages

- [Dictation](features/dictation.md)
- [Transcription](features/transcription.md)
- [Intent post-processing and safe dictation](features/intent-postprocessing.md)
- [Settings and engine management](features/settings-and-engine-management.md)
- [API](api.md)
- [Data model](data-model.md)

<!-- lane-pilot:backlinks -->
## Referenced by

- [BB Voice Input — Overview](overview.md)
