---
title: Settings and engine management
type: component
created: 2026-10-01
updated: 2026-11-14
status: active
confidence: high
tags: [settings, engines, models]
sources:
  - app.tsx
  - server.ts
  - src/settings-store.ts
  - src/ai-pass-prompts.ts
  - src/frontend/dictation-behavior.ts
  - src/frontend/dictation-settings.ts
  - src/frontend/hotkey.ts
  - src/contract.ts
  - src/setup.ts
  - src/paths.ts
  - host.ts
  - src/download.ts
  - src/model-store.ts
  - src/secret-store.ts
  - src/i18n/index.ts
  - src/frontend/words.ts
  - src/frontend/global-voice-session.ts
  - python/engines.py
---
# Settings and engine management

TL;DR: The settings page edits typed plugin settings, selects the recognition machine and provider keys, publishes browser dictation behavior and AI settings snapshots, and invokes RPC methods for engine setup, model downloads, disk cleanup, and status refresh (`app.tsx:456-575`, `server.ts:367-535`).

## Purpose

The page groups settings under General, Dictation, Vocabulary, Cloud, and Data tabs (`app.tsx:109-125`). It configures recognition, dictation stop-on-silence and auto-send, speaker-intent AI editing, and also presents machine/engine status, setup and download actions, model files, recording count, and history-related configuration (`server.ts:49-105`, `app.tsx:456-575`, `app.tsx:749-883`).

## How it works

1. On mount, `VoiceInputSettings` (`app.tsx:456`) calls `refresh`, `refreshModels`, and `rpc.call("catalogKeys", null)` to load `state`, `diskModels`, and Env Catalog keys (`app.tsx:471-512`).
2. The server resolves the configured recognition host and combines host status, identity, config, secret-presence flags, and plugin settings in the `state` response (`server.ts:369-434`).
3. On state load, `VoiceInputSettings` publishes confirmed server AI-pass configuration to `dictation-settings`, the selected platform hotkey, and `dictationBehaviorFromSettings` to `localStorage` (`app.tsx:487,498-503`).
4. Inside `save`, editing a setting optimistically updates state and calls `updateSettings`; the server writes keys separately, sanitizes ordinary settings, pushes config to connected hosts, and publishes `state-changed` (`app.tsx:525-556`, `server.ts:489-509`). On success, `publishHotkeyConfig` runs for hotkey patches (`app.tsx:535-550`), and `refresh` republishes `publishDictationSettings` and triggers `publishDictationBehavior` (`app.tsx:484-503,555`).
5. Engine setup, model download, and model deletion call their corresponding RPC operations and refresh state/models after completion (`app.tsx:557-575`, `server.ts:465-488`, `server.ts:510-519`).
6. Model progress arrives over realtime signals; page state is updated without polling while a download runs (`server.ts:189-202`, `app.tsx:516-526`).

### Settings page state and saves

`VoiceInputSettings` starts with empty state, model, and catalog values, then loads `state`, `diskModels`, and `catalogKeys` on mount. A state response is accepted only if no save is pending and no later refresh or settings revision superseded it. State RPC errors show a toast; model RPC errors clear the model list; catalog errors set catalog unavailable. Loaded UI language updates frontend language, and loaded settings publish server-confirmed AI settings, dictation behavior, and the selected platform hotkey (`app.tsx:464-526`).

A save increments the pending counter and settings revision, optimistically merges the patch into page state, and queues `updateSettings` behind earlier saves. Success publishes hotkey configuration only for hotkey patches and publishes `dictation-behavior` only for `autoSend`/`silenceStopSeconds` patches. Failure shows a toast; every completion decrements the counter, and the last pending save triggers refresh (which updates confirmed `dictation-settings`) (`app.tsx:528-555`). Realtime model progress updates the progress field without polling, while `state-changed` refreshes page state and model inventory (`app.tsx:516-526`).

Setup and download actions set a busy marker and call their respective RPC methods. A ready result produces a success toast; a not-ready result or thrown RPC produces an error toast. Successful completion refreshes state, and the busy marker clears in `finally` (`app.tsx:557-575`).

### Recognition machine listing

`listMachines` calls BB's host list and returns `[]` if that call throws. It filters to `status === "connected"`, then requests identity for each remaining host in parallel. Identity failure leaves `platform` null but preserves that host's ID and name. `localEnginesPossible` is true only for `darwin` (`server.ts:798-833`). When CLI commands omit `--machine`, `resolveHostId` falls back to `(await readSettings()).machine || undefined` (`server.ts:633`).

### Recording retention write

`keepRecording` takes the decoded audio buffer and an extension already derived from the caller filename or MIME type. It uses the current UTC date for a subdirectory and a UTC time-of-day plus six UUID characters for the filename, creates the date directory recursively, and returns the path after writing. Directory creation or file write failure is caught and represented as `null`; `executeAudioTranscription` then writes the bytes into its temporary directory instead (`host.ts:165-177`, `host.ts:415-425`).

### Plugin entry and RPC contract

`plugin(bb)` reads/writes non-secret settings through BB KV using key `settings`, builds a host client for the management contract (`bb.hosts.experimental_client`), and retains the latest model-progress signal before relaying it to the settings page. `currentConfig` maps saved settings (including `aiPassTrigger`, `aiPassMode`, and `aiPassPrompt`) into host config while leaving secret values blank. `pushConfig` iterates connected hosts, applies that config to each, and returns delivered and failed host names (`server.ts:164-202`, `server.ts:204-245`, `server.ts:252-269`).

After a two-second registration delay, startup migrates legacy secrets where possible, syncs Env Catalog-linked keys, and pushes config. Migration exits when host resolution or secret status is unavailable; already-present keys are skipped. Catalog lookup/write failures are logged per key, and initial push failures are logged unless the plugin context has gone stale. Disposal clears a push that has not started (`server.ts:277-304`, `server.ts:322-363`).

The `rpcContract` validates each settings-page method's input and result with Zod: state and status payloads, environment/catalog lists, setup/download results, model inventory and deletion, settings patches, transcription results, and `improveText` calls have distinct shapes. `plugin` registers implementations for these methods (`server.ts:49-162`, `server.ts:367-535`). State has two branches: if recognition-host resolution throws, it returns null machine identifiers, an empty engine list, the error and available machines, while retaining settings and the configured active engine; otherwise it combines host status/identity/secrets with settings and model progress, marking local engines unsupported when the identity platform is not Darwin. Catalog lookup catches unavailable-plugin errors and returns `available: false`; host operations can reject through RPC. `updateSettings` stores manual/catalog secrets on the resolved host, sanitizes ordinary values, writes KV, pushes config and publishes `state-changed` (`server.ts:369-448`, `server.ts:489-509`).

The entry also registers the compatible `local-voice` AI service and CLI group. The AI service converts audio to base64, calls the shared transcription path (`transcribeDirect`), throws when its result is not ok, and returns text on success. CLI registration exposes status, setup, history, config, download, file transcription and settings delivery; command exceptions become exit code 1 with a described error (`server.ts:537-557`, `server.ts:559-616`, `server.ts:617-763`).

### Audio transcription request execution

`executeAudioTranscription` reads host config with secrets, applies a request-specific UI language when supplied, decodes base64, and derives an extension from filename first or MIME type second. When `saveRecordings` is enabled it tries `keepRecording`; if that returns null or saving is disabled, it creates a UUID-named temporary file. It passes both the working path and nullable saved path to `runTranscription`, along with prompt and a default 600,000 ms timeout. Success maps the outcome to `{ ok: true, model: engine, text, rawText }` (`rawText` omitted when equal to `text`). Any thrown value maps to `{ ok: false }`, using code `timeout` only for the exact message `timeout` and `request_failed` otherwise; timeout text is localized (`host.ts:402-447`).

Failures before the `try` block, such as config read, directory creation or temporary audio write failures, reject the host handler. Failures from `runTranscription` are caught and returned in the result shape; the browser or AI service decides how to surface that failure (`host.ts:402-447`, `host.ts:563-570`).

## Modes

| Setting/action | Inputs and limits | Result | Evidence |
|---|---|---|---|
| Recognition engine | `whisper`, `gigaam`, `openai`, `google`, `groq`; local engines need Python 3 and ffmpeg, and source marks MLX Whisper as Apple Silicon-only (`src/contract.ts:10`, `src/setup.ts:70-97`, `src/paths.ts:24-29`). | Local engines install Python packages; cloud setup installs no packages, and GigaAM can fall back from MPS to CPU (`src/setup.ts:70-123`, `python/engines.py:85-108`). | `server.ts:394-409`, `server.ts:818-824` |
| Recognition machine | Empty means BB server host; otherwise a configured machine identifier/name (`src/settings-store.ts:25-30`). | The server pushes config to every connected host, while each host RPC resolves its target host (`server.ts:252-269`, `server.ts:835-871`). | `server.ts:825-869` |
| Whisper model | One of the configured values in `WHISPER_MODELS`; default is the 4-bit large-v3 repository (`src/settings-store.ts:13-19`). | Model downloads to Hugging Face cache; the selected model is reported as active (`src/model-store.ts:10-18`, `host.ts:610-622`). | `src/settings-store.ts:13-19` |
| API key | Manual secret or Env Catalog link; host environment variable name is another setting (`server.ts:41-46`, `server.ts:489-509`). | Secret is stored on the recognition host (`setSecret`/`secretsStatus`, `host.ts:455-472`); `state` returns `secretsState` booleans and `aiPassKeySource` (`server.ts:441-445`). | `src/secret-store.ts:36-53` |
| `keepDays` | Integer from 0 to 3650 inclusive (`src/settings-store.ts:59`). | `0` disables pruning; positive values remove older dated recording directories after successful transcription (`host.ts:179-193`, `host.ts:389-398`). | `host.ts:179-193` |
| UI language | `auto` or one of eight language codes; `auto` follows the BB document language (`src/settings-store.ts:23`, `src/i18n/index.ts:13-33`). | Regional codes such as `pt-BR` resolve by their base code; unsupported codes use English. The browser loads the saved choice through `uiLanguage`, and recording requests carry the resolved language (`src/i18n/index.ts:29-35`, `src/frontend/words.ts:7-10`, `src/frontend/words.ts:36-51`, `src/frontend/global-voice-session.ts:35-41`). | `src/i18n/index.ts:13-35` |
| Dictation hotkey | Separate `hotkey*` settings for macOS/other and `hotkeyWin*` settings for Windows; Windows defaults to right Ctrl, other platforms to right Option (`src/frontend/hotkey.ts:26-53`, `src/frontend/hotkey.ts:149-205`, `src/settings-store.ts:60-71,112-123`). | UI selects platform-specific presets and captures a custom key. Windows presets include Ctrl, Alt, Caps Lock, and F8; non-Windows presets include Option, Command, and Control (`app.tsx:417-454`, `src/frontend/hotkey.ts:65-80`). | `app.tsx:354-454` |
| Stop on silence & auto-send | `silenceStopSeconds` (`0`–`10`, UI presets `0`, `1`, `1.5`, `2`, `2.5`, `3`, `5`), `autoSend` boolean (`src/settings-store.ts:72-73,124-125`). | Published via `dictation-behavior` localStorage; auto-send is disabled when enabled AI editing is `manual` or `intent` (`app.tsx:501,542,749-785`, `src/frontend/dictation-behavior.ts:18-41`, `src/frontend/global-voice-session.ts:406`). | `app.tsx:749-785` |
| AI post-processing | `aiPassTrigger` (`automatic`/`manual`), `aiPassMode` (`terms`/`intent`), `aiPassPrompt` (up to 8,000 chars) (`src/settings-store.ts:50-53`, `src/ai-pass-prompts.ts:1-15`). | Controls automatic vs composer Improve execution and strict term repair vs speaker-intent editing (`host.ts:219-241`, `app.tsx:787-883`). See [Intent post-processing](intent-postprocessing.md). | `app.tsx:787-883` |

### GigaAM execution modes and outcomes

`GigaamEngine.warmup` calls `_ensure_model`. On first use, `_ensure_model` selects MPS when Torch reports it available, otherwise CPU; it loads fixed model `v3_e2e_rnnt` and enables fp16 only on MPS. If model loading fails on MPS it retries on CPU; a CPU load failure propagates. Later calls reuse the cached model (`python/engines.py:75-108`).

For transcription, the engine converts non-WAV audio to 16 kHz mono WAV, then reads the samples and downmixes multi-channel input. Audio within the configured 22-second chunk size stays whole. Longer audio is split at Silero VAD speech boundaries; if VAD import/detection fails or returns no boundaries, equal chunks are used. A speech segment longer than the limit is hard-split. The engine transcribes chunks in order, omits empty chunk results, joins the rest with spaces, and cleans temporary WAV files in `finally` (`python/engines.py:123-154`, `python/engines.py:156-192`, `python/engines.py:195-222`).

If chunk transcription raises `RuntimeError` or `NotImplementedError` while on MPS, the model is loaded on CPU and that chunk is retried once. The retry error propagates; the same errors on CPU propagate without fallback. Audio conversion failure raises `EngineError` with the end of ffmpeg stderr (`python/engines.py:110-122`, `python/engines.py:195-210`).

## Business rules

- Settings use per-field validation and merge with defaults, so one malformed or obsolete field does not erase other valid settings (`src/settings-store.ts:136-154`).
- Windows and non-Windows hotkey values occupy separate settings fields; `hotkeyFromSettings` and `hotkeyToSettings` select the matching field family based on detected platform (`src/frontend/hotkey.ts:44-53`, `src/frontend/hotkey.ts:149-205`).
- `sanitizePatch` copies only keys present in defaults, validates that partial object, and returns `{}` when validation fails; unknown-only patches validate as an empty object (`src/settings-store.ts:157-166`).
- Writing a manual key clears that provider's catalog link; selecting a non-empty catalog key loads the value and stores it on the selected host (`server.ts:489-509`).
- Secret values are omitted from the `state` response (`server.ts:369,441-445`), which forwards `secretsStatus` booleans and `aiPassKeySource` (`src/contract.ts:146-157`).
- Local engines are marked unsupported when the selected host platform does not support them; cloud engines remain supported (`server.ts:394-409`).
- Setup requires Python 3 and ffmpeg for local engines. The plugin searches known executable paths and then `which`; cloud setup returns ready without installing packages (`src/setup.ts:16-60`, `src/setup.ts:70-97`).
- Model deletion stops the engine daemon before removing the requested model and returning the freed byte count (`host.ts:624-629`).

## Public API

| RPC operation | File | Purpose |
|---|---|---|
| `state`, `catalogKeys`, `envKeys` | `server.ts:369-464` | Load settings, engine/host state, catalog key names, and environment variable names. |
| `setupEngine`, `downloadEngineModel`, `diskModels`, `deleteEngineModel` | `server.ts:465-488`, `server.ts:510-519` | Install engines, download/list/delete model assets. |
| `updateSettings` | `server.ts:489-509` | Save validated settings and synchronize host config/secrets. |
| `improveText` | `server.ts:527-534` | Run manual AI post-processing on edited/dictated text. |

## Failures

- If no recognition host can be resolved, page state reports the resolution error, lists available machines, and omits engine status (`server.ts:369-388`).
- If Env Catalog is missing or unavailable, the catalog RPC catches the call failure and returns `available: false` with no names (`server.ts:435-448`).
- If the selected platform cannot run a local engine, the state marks that engine unsupported and includes the platform reason (`server.ts:394-409`).
- The local-engine UI support check tests only `platform === "darwin"`; the page's setup RPC does not repeat that check, while the source comment identifies MLX Whisper as Apple Silicon-only (`server.ts:394-409`, `server.ts:465-474`, `server.ts:818-824`, `src/paths.ts:24-29`).
- If Python or ffmpeg is missing, local setup returns `ready: false` with the missing prerequisite in `detail` (`src/setup.ts:79-97`).
- If a download or RPC call throws, the settings page shows an error toast; model download state also emits an error signal (`app.tsx:516-575`, `host.ts:582-608`).

## Gotchas

- A cloud engine can report `needs-key`; local engine readiness is based on Python package import, not on the presence of a downloaded model (`src/setup.ts:129-153`).
- Model caches are in the user's home directory, not under the plugin host data directory (`src/model-store.ts:9-18`).
- Settings are stored on the server but recognition runs on the selected host; secrets and runtime config have separate locations (`server.ts:164-185`, `server.ts:252-269`, `src/paths.ts:8-21`).

<!-- lane-pilot:backlinks -->
## Referenced by

- [Architecture](../architecture.md)
- [BB Voice Input — Overview](../overview.md)
