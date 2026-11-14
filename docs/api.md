---
title: Plugin API and commands
type: component
created: 2026-10-01
updated: 2026-11-14
status: active
confidence: medium
tags: [api, rpc, cli]
sources:
  - server.ts
  - app.tsx
  - src/frontend/global-voice-session.ts
  - src/frontend/improvement-actions.tsx
  - python/voiced.py
  - src/daemon.ts
  - src/contract.ts
  - src/host-contract.ts
  - src/ai-pass-prompts.ts
  - src/frontend/words.ts
  - host.ts
---
# Plugin API and commands

TL;DR: The plugin exposes BB plugin RPC methods, host RPC handlers, one AI voice service, browser HTTP RPC calls for language bootstrap, fallback transcription, and manual improvement, and the `bb voice-input` CLI command group (`server.ts:49-162`, `src/contract.ts:116-237`, `server.ts:559-616`, `src/frontend/words.ts:36-51`, `src/frontend/improvement-actions.tsx:10-28`).

## Purpose

This page lists interfaces implemented by the plugin. It does not define a standalone public REST API: the settings UI uses BB plugin RPC and the normal transcription path is registered as an AI service (`app.tsx:456-575`, `server.ts:559-583`).

## How it works

1. BB invokes the exported `plugin()` entry point in `server.ts`; it registers handlers against `rpcContract` (`server.ts:49-162`, `server.ts:164-166`, `server.ts:367-535`).
2. The settings UI calls RPC methods through the SDK's `useRpc` hook (`app.tsx:456-508`).
3. The server uses `managementContract` to call host methods; `hostContract` aliases `managementContract` (`src/contract.ts:116-237`, `src/host-contract.ts:1-4`).
4. The server registers `local-voice` as an AI service and forwards `File` audio as base64 to host `transcribeDirect` (`server.ts:559-583`, `server.ts:537-557`).
5. The CLI is registered separately as `voice-input` and dispatches status, setup, config, download, transcribe, history, and settings-delivery commands (`server.ts:585-763`).

### Plugin entry point

`plugin()` creates a host client, reads and writes the `settings` KV value, and subscribes to model-progress signals. It schedules legacy-key migration, Env Catalog synchronization, and config delivery after registration; disposal clears that timer. It then registers page RPC handlers, the `local-voice` service, and the CLI group. If `state` cannot resolve a host, it returns machine discovery and saved settings with engine status omitted. Catalog lookup failure returns `available: false`; setup and download handler failures propagate through RPC, while `transcribeAudio` catches errors and returns its `{ ok, text, error }` result shape and `improveText` calls the host with a 40-second timeout (`server.ts:164-202`, `server.ts:252-269`, `server.ts:339-363`, `server.ts:367-535`, `server.ts:559-616`).

## Modes

| Interface | Transport | Caller | Result |
|---|---|---|---|
| Plugin page RPC | BB plugin RPC | Settings page via `useRpc` | State, settings, engine/model operations (`app.tsx:456-535`, `server.ts:49-145`). |
| Host management RPC | BB host RPC | Plugin server | Host identity, config, setup, status, secrets, models, file/direct transcription, text improvement, history (`src/contract.ts:116-237`). |
| AI service | BB AI-services contract | BB voice transcription | `local-voice` returns text or throws a transcription error (`server.ts:559-583`). |
| Browser HTTP calls | `POST /api/v1/plugins/voice-input/rpc/transcribeAudio` and `improveText` | Global dictation session when no injected transcriber exists, or manual improvement actions | JSON result with `ok`, `text`, optional `rawText`, and `error`, or improved text `{ text }` (`src/frontend/global-voice-session.ts:460-476`, `src/frontend/improvement-actions.tsx:10-28`). |
| CLI | `bb voice-input <command>` | BB CLI user | Text output and command exit status (`server.ts:585-763`). |

The plugin source declares RPC method names and contracts, but does not declare the SDK-managed HTTP paths for those methods. The browser directly calls the `uiLanguage`, `transcribeAudio`, and `improveText` paths (`src/frontend/words.ts:36-44`, `src/frontend/global-voice-session.ts:460-476`, `src/frontend/improvement-actions.tsx:10-28`).

## Business rules

- `plugin()` registers page handlers with `bb.rpc.register(rpcContract, handlers)` and registers the `voice-input` command group with `bb.cli.register` (`server.ts:367-368`, `server.ts:585-616`).
- The UI RPC contract validates method inputs and outputs with Zod (`server.ts:49-162`). Host RPC input and output schemas are strict (`src/contract.ts:116-237`).
- Provider secret values are accepted by settings update but written through host RPC; the UI receives configured booleans and key-source labels (`server.ts:489-509`, `server.ts:415-425`).
- Host management methods are an internal plugin-to-host interface, not HTTP route names (`src/host-contract.ts:1-4`).
- `runTranscription` builds the local/OpenAI/Groq recognition `hint` exclusively from `buildRecognitionPrompt(entries, PROMPT_BUDGET_CHARS)` when `vocabularyPrompt` is true (or `null` otherwise) and ignores caller-supplied `args.prompt` (`host.ts:287-290`).

## Public API

### Settings page RPC

The endpoint path prefix is managed by BB. Input/output shapes below follow `rpcContract`; `null` means the method accepts no payload (`server.ts:49-162`).

| Method | Path | Caller | Purpose and payload | Auth |
|---|---|---|---|---|
| `state` | BB-managed plugin RPC method `state` | Settings UI | Returns machine, engines, settings, provider-key status, model options, and progress. | BB plugin RPC; no plugin-specific check (`server.ts:49-105`, `server.ts:369-434`). |
| `envKeys` | BB-managed plugin RPC method `envKeys` | Settings UI | Returns names declared by BB and visible to the recognition host; values are not returned (`server.ts:106-110`, `server.ts:449-464`). | BB plugin RPC; no plugin-specific check. |
| `catalogKeys` | BB-managed plugin RPC method `catalogKeys` | Settings UI | Returns Env Catalog availability and variable names (`server.ts:111-114`, `server.ts:435-448`). | BB plugin RPC; no plugin-specific check. |
| `setupEngine` | BB-managed plugin RPC method `setupEngine` | Settings UI | `{ engine }`; set up one recognition engine (`server.ts:115-118`, `server.ts:465-474`). | BB plugin RPC; no plugin-specific check. |
| `downloadEngineModel` | BB-managed plugin RPC method `downloadEngineModel` | Settings UI | `{ engine }`; download a local engine model (`server.ts:119-122`, `server.ts:510-519`). | BB plugin RPC; no plugin-specific check. |
| `diskModels` | BB-managed plugin RPC method `diskModels` | Settings UI | Returns cached model records (`server.ts:123-136`, `server.ts:475-478`). | BB plugin RPC; no plugin-specific check. |
| `deleteEngineModel` | BB-managed plugin RPC method `deleteEngineModel` | Settings UI | `{ engine, model }`; delete a model and return bytes freed (`server.ts:137-140`, `server.ts:479-488`). | BB plugin RPC; no plugin-specific check. |
| `updateSettings` | BB-managed plugin RPC method `updateSettings` | Settings UI | Scalar record patch; saves valid settings and host secrets (`server.ts:141-145`, `server.ts:489-509`). | BB plugin RPC; no plugin-specific check. |
| `uiLanguage` | `POST /api/v1/plugins/voice-input/rpc/uiLanguage` | Browser dictation bootstrap | Returns the saved UI language preference (`server.ts:146`, `server.ts:368`, `src/frontend/words.ts:36-51`). | BB RPC route; no plugin-specific check. |
| `transcribeAudio` | `POST /api/v1/plugins/voice-input/rpc/transcribeAudio` | Browser fallback | Base64 audio, MIME type, optional filename, prompt and UI language; returns `{ ok, text, rawText?, error }` (`server.ts:147-156`, `server.ts:520-525`, `src/frontend/global-voice-session.ts:460-476`). | BB RPC route; no plugin-specific check. |
| `improveText` | `POST /api/v1/plugins/voice-input/rpc/improveText` | Browser composer improvement action | `{ text, uiLanguage? }`; runs host `improveText` with a 40-second timeout and returns `{ ok, text, error }` (`server.ts:158-161`, `server.ts:527-534`, `src/frontend/improvement-actions.tsx:10-28`). | BB RPC route; no plugin-specific check. |

### Host RPC

Host method payloads and output schemas are declared in `managementContract`, and `hostContract` aliases it (`src/contract.ts:116-237`, `src/host-contract.ts:1-4`, `host.ts:449-648`).

| Method | Path | Caller | Purpose | Auth |
|---|---|---|---|---|
| `identify` | Host RPC method `identify` | Plugin server | Return host name and platform. | BB host RPC; no method-level plugin check (`src/contract.ts:117-121`, `host.ts:453`). |
| `applyConfig` | Host RPC method `applyConfig` | Plugin server | Persist sanitized voice config and stop obsolete local daemons. | BB host RPC; no method-level plugin check (`src/contract.ts:122-125`, `host.ts:482-499`). |
| `setup` | Host RPC method `setup` | Plugin server | Set up selected engine and optionally reinstall. | BB host RPC; no method-level plugin check (`src/contract.ts:126-131`, `host.ts:501-506`). |
| `status` | Host RPC method `status` | Plugin server | Return paths, engine readiness, model bytes, and recording count. | BB host RPC; no method-level plugin check (`src/contract.ts:132-142`, `host.ts:508-542`). |
| `downloadModel` | Host RPC method `downloadModel` | Plugin server | Download a local model and emit progress. Cloud engines return ready without a model download. | BB host RPC; no method-level plugin check (`src/contract.ts:144-148`, `host.ts:582-608`). |
| `envKeys` | Host RPC method `envKeys` | Plugin server | Return matching, non-empty environment variable names. | BB host RPC; values are omitted (`src/contract.ts:149-152`, `host.ts:474-480`). |
| `setSecret` | Host RPC method `setSecret` | Plugin server | Write one of four named provider keys. | BB host RPC; value is stored in the host secret file (`src/contract.ts:154-162`, `host.ts:455-460`). |
| `secretsStatus` | Host RPC method `secretsStatus` | Plugin server | Return configured flags and AI-pass key source, never secret values. | BB host RPC (`src/contract.ts:164-177`, `host.ts:462-472`). |
| `listModels` | Host RPC method `listModels` | Plugin server | List cached models with active flags. | BB host RPC (`src/contract.ts:178-196`, `host.ts:610-622`). |
| `deleteModel` | Host RPC method `deleteModel` | Plugin server | Stop the engine daemon and delete a model cache. | BB host RPC (`src/contract.ts:197-202`, `host.ts:624-629`). |
| `transcribeFile` | Host RPC method `transcribeFile` | Plugin server | Transcribe a file already on the selected host. | BB host RPC (`src/contract.ts:203-208`, `host.ts:631-643`). |
| `transcribeDirect` | Host RPC method `transcribeDirect` | Plugin server | Decode and transcribe browser or `local-voice` base64 audio, returning optional `rawText`. | BB host RPC (`src/contract.ts:209-227`, `host.ts:563-570`). |
| `improveText` | Host RPC method `improveText` | Plugin server | Run manual speaker-intent AI editing on `text` (`1–50,000` chars) with optional `uiLanguage` override. | BB host RPC (`src/contract.ts:211-214`, `host.ts:572-580`). |
| `historyList` | Host RPC method `historyList` | Plugin server | Return the most recent 1–200 parsed history entries. | BB host RPC (`src/contract.ts:232-236`, `host.ts:544-561`). |

### CLI commands

The command group and usage strings are registered at `server.ts:585-616`; argument parsing and dispatch are at `server.ts:617-763`. When `--machine` is omitted on host-targeted commands, the CLI falls back to the saved `settings.machine` value before selecting a host (`server.ts:633`).

| Method | Path / command | Caller | Purpose | Auth |
|---|---|---|---|---|
| `voice-input status` | `bb voice-input status [--machine <name>]` | BB CLI | Show data path, Python, ffmpeg, recording count, and engine status. | BB CLI; no plugin-specific check (`server.ts:589`, `server.ts:635-655`). |
| `voice-input setup` | `bb voice-input setup [whisper|gigaam] [--reinstall] [--machine <name>]` | BB CLI | Install the selected/configured engine and push config (`server.ts:591-594`, `server.ts:657-670`). | BB CLI; no plugin-specific check. |
| `voice-input history` | `bb voice-input history [N] [--machine <name>]` | BB CLI | Print recent transcripts; N is clamped to 1–200 (`server.ts:595`, `server.ts:737-756`). | BB CLI; no plugin-specific check. |
| `voice-input config` | `bb voice-input config [key value]` | BB CLI | Print settings or set one known setting after type validation (`server.ts:597-600`, `server.ts:672-699`). | BB CLI; no plugin-specific check. |
| `voice-input download` | `bb voice-input download [whisper|gigaam] [--machine <name>]` | BB CLI | Download a model for the requested or configured engine (`server.ts:602-605`, `server.ts:701-716`). | BB CLI; no plugin-specific check. |
| `voice-input transcribe` | `bb voice-input transcribe <path> [--machine <name>]` | BB CLI | Transcribe a file already on the recognition host (`server.ts:607-610`, `server.ts:718-735`). | BB CLI; no plugin-specific check. |
| `voice-input apply-settings` | `bb voice-input apply-settings` | BB CLI | Push the current configuration to connected hosts (`server.ts:612-615`, `server.ts:621-631`). | BB CLI; no plugin-specific check. |

## Gotchas

- The `transcribeAudio` browser fetch is the fallback path only; normal AI service use passes through BB's AI service registration (`src/frontend/global-voice-session.ts:460-476`, `server.ts:559-583`).
- Host methods are strict Zod RPC contracts; the plugin source defines method names and schemas, not their HTTP route implementation (`src/contract.ts:116-237`, `src/host-contract.ts:1-4`).
- The command help lists the supported CLI forms; unrecognized commands return exit code 1 (`server.ts:585-615`, `server.ts:758-760`).

### Local daemon protocol

The host communicates with one Python daemon per engine over a Unix domain socket. `ensureDaemon` first pings an existing socket (`isAlive`, which treats a timeout on an already-connected socket as a busy live daemon) and returns if it responds. Otherwise it removes the stale socket, materializes embedded Python files, checks that the engine virtualenv interpreter exists, launches `voiced.py` detached with idle-timeout and telemetry environment settings, then polls every 250 ms until the socket answers or the 20-second startup deadline raises a localized error. Missing interpreter raises a localized engine-missing error. `callDaemon` writes one JSON request terminated by a newline and reads the first newline-terminated JSON response; it rejects on timeout, socket error, or invalid JSON (`src/daemon.ts:91-116`, `src/daemon.ts:122-165`, `src/daemon.ts:42-83`).

`voiced.py` requires a socket path argument (otherwise it prints usage and exits with code 2), creates the socket parent directory, replaces any old socket path, binds and listens with backlog 8, then sets socket permissions to `0600`. Its accept loop handles each accepted client on a daemon thread and stops accepting when idle timeout expires or a client triggers shutdown; an accept error or unexpected client-serving exception is logged while threads lock `_lock` around engine calls and use `_release_socket` with an inode check so shutdown only unlinks the socket it bound (`python/voiced.py:66-74`, `python/voiced.py:88-98`, `python/voiced.py:137-180`). `_serve_client` reads through the first newline, returns without a response if the peer closes early, parses one JSON request, maps `EngineError` and other exceptions to `{ ok: false, code: "request_failed", message }`, releases the socket before replying on shutdown, writes one JSON response line, and returns cleanly (`python/voiced.py:101-123`). `stopDaemon` sends shutdown when a socket exists, tolerates a daemon that already exited, then removes the socket path (`src/daemon.ts:167-176`).

`hostContract` aliases `managementContract` (`src/host-contract.ts:1-4`, `host.ts:449-452`).

`managementContract` declares strict input and output objects for identity, config, setup, status, model download, environment names, secret writes/status, model listing/deletion, file/direct transcription, manual text improvement, and history. Setup/download may include a UI language; direct audio requires non-empty base64; file transcription requires a non-empty path and positive timeout; `improveText` requires non-empty `text`; history limits are 1–200. Extra fields and invalid values fail schema validation before a handler receives input (`src/contract.ts:116-237`).

`executeAudioTranscription` reads host config plus secrets, applies a request UI language override when present, decodes base64 audio, and derives its extension from filename/MIME type. With retention enabled it calls `keepRecording`; if no saved path results, it writes a UUID-named temporary file. It calls `runTranscription` with a 600-second default timeout, returning `{ ok: true, model, text, rawText }` on success (`rawText` is omitted unless different from `text`). A thrown error becomes `timeout` only when its message equals `timeout`; other errors use `request_failed`, with timeout text localized (`host.ts:402-447`). Both `transcribeDirect` and `local-voice` rely on `executeAudioTranscription` (`host.ts:563-570`, `server.ts:559-583`).

## Failures

- Zod rejects inputs that do not match the declared plugin or host RPC schema before valid handler processing (`server.ts:49-162`, `src/contract.ts:116-237`).
- `transcribeAudio` catches transcription errors and returns `{ ok: false, text: "", error }` (`server.ts:520-525`).
- A missing file passed to `transcribeFile` throws a path-specific error on the host (`host.ts:631-643`).
- CLI handler errors are returned with exit code 1 and the error text on stderr (`server.ts:619-620`, `server.ts:760-762`).

<!-- lane-pilot:backlinks -->
## Referenced by

- [Architecture](architecture.md)
- [Deployment](deployment.md)
- [BB Voice Input — Overview](overview.md)
