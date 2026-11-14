---
title: Data model
type: data-model
created: 2026-10-01
updated: 2026-11-14
status: active
confidence: high
tags: [data-model, storage, privacy]
sources:
  - src/settings-store.ts
  - app.tsx
  - src/i18n/index.ts
  - src/vocabulary.ts
  - server.ts
  - src/contract.ts
  - src/paths.ts
  - src/secret-store.ts
  - host.ts
  - src/model-store.ts
  - src/setup.ts
  - python/download.py
  - scripts/embed-assets.mjs
  - src/frontend/global-voice-session.ts
  - src/frontend/composer-insert.ts
  - src/frontend/hotkey.ts
  - src/frontend/dictation-behavior.ts
  - src/frontend/dictation-settings.ts
  - src/frontend/manual-improvement.ts
  - src/ai-pass.ts
  - src/frontend/voice-interceptor.ts
---
# Data model

TL;DR: The plugin stores settings in BB key-value storage and host files, secrets and media on the selected recognition host, model caches in the host user's home directory, and composer drafts plus dictation/hotkey snapshots in browser localStorage (`server.ts:164-175`, `src/paths.ts:8-21`, `src/frontend/global-voice-session.ts:83-109`, `src/frontend/dictation-behavior.ts:15-41`).

## Schema overview

There is no SQL database or relational schema in this package. The diagram maps the persisted and in-memory records and file collections owned or used by the plugin (`server.ts:164-175`, `src/paths.ts:8-21`, `src/frontend/global-voice-session.ts:583-686`).

```mermaid
erDiagram
  PLUGIN_SETTINGS ||--|| HOST_CONFIG : "settings sync"
  HOST_CONFIG ||--|| HOST_SECRETS : "key lookup"
  HOST_CONFIG ||--o{ TRANSCRIPTION_HISTORY : "successful runs"
  TRANSCRIPTION_HISTORY }o--o| RECORDING_FILE : "audioPath"
  RECORDING_FILE ||--o| TRANSCRIPT_SIDECAR : "saved beside audio"
  TEMP_AUDIO }o--|| HOST_CONFIG : "transcribed without retention"
  MODEL_CACHE }o--|| HOST_CONFIG : "active engine/model"
  HOTKEY_SNAPSHOT ||--|| PLUGIN_SETTINGS : "browser copy"
  BEHAVIOR_SNAPSHOT ||--|| PLUGIN_SETTINGS : "browser copy"
  BB_DRAFTS ||--o{ DICTATION_SESSION : "transcript insertion"
```

The edges describe code relationships rather than database foreign keys: settings are synchronized by name/value mapping, history links to recordings through a path, and model activity is computed from current config (`server.ts:204-245`, `host.ts:244-264`, `host.ts:610-622`).

## Collections

### Plugin settings

**Purpose:** Persist non-secret user settings in the BB plugin key-value store under key `settings` (`server.ts:164-175`). The schema is strict and `mergeSettings` preserves valid known fields while filling defaults (`src/settings-store.ts:21-75`, `src/settings-store.ts:136-154`).

| Field | Meaning | Evidence |
|---|---|---|
| `uiLanguage` | UI language key: `auto` (`src/settings-store.ts:23`), or one of the `UI_LANGUAGES` / `DICTIONARIES` keys (`en`, `ru`, `de`, `fr`, `es`, `pt`, `zh`, `ja`) (`src/i18n/index.ts:13-27`). | `src/settings-store.ts:23` |
| `engine` | Engine ID: `whisper`, `gigaam`, `openai`, `google`, or `groq` (`src/contract.ts:10`). | `src/settings-store.ts:24` |
| `machine` | Empty for the BB server host, or a host ID/name used to route recognition (`src/settings-store.ts:25-30`). | `src/settings-store.ts:30` |
| `whisperModel` | Whisper model label/repository identifier; defaults to `large-v3 4-bit (быстрее, рекомендуется)`; allowed UI choices are in `WHISPER_MODELS` (`src/settings-store.ts:13-19`). | `src/settings-store.ts:31,83` |
| `language` | Recognition language: `auto`, `ru`, `en`, `de`, `fr`, `es`, `pt`, or `it` (`src/contract.ts:13`). | `src/settings-store.ts:32` |
| `vocabulary` | User text containing names/terms parsed by `parseVocabulary`. | `src/settings-store.ts:33`, `src/vocabulary.ts:14-36` |
| `vocabularyRepair` | Boolean enabling deterministic vocabulary-term repair. | `src/settings-store.ts:34`, `host.ts:206-214` |
| `vocabularyPrompt` | Boolean enabling vocabulary text as a recognition hint. | `src/settings-store.ts:35`, `host.ts:287-290` |
| `cleanupFillers` | Boolean enabling filler removal. | `src/settings-store.ts:36`, `host.ts:216-220` |
| `cleanupQuotes` | Boolean enabling language-specific quote cleanup. | `src/settings-store.ts:37`, `host.ts:216-220` |
| `openaiBaseUrl` | OpenAI-compatible transcription endpoint; defaults to `https://api.openai.com/v1`. | `src/settings-store.ts:38,90` |
| `openaiModel` | Transcription model; defaults to `gpt-4o-transcribe`. | `src/settings-store.ts:39,91` |
| `openaiKeyEnv` | Name of a host environment variable used for the OpenAI key. | `src/settings-store.ts:40`, `host.ts:99-111` |
| `openaiKeyCatalog` | Env Catalog variable name linked to the OpenAI key; empty means manual key source. | `src/settings-store.ts:41`, `server.ts:489-509` |
| `googleBaseUrl` | Google API endpoint; defaults to `https://generativelanguage.googleapis.com`. | `src/settings-store.ts:42,94` |
| `googleModel` | Google transcription model; defaults to `gemini-3.5-transcribe`. | `src/settings-store.ts:43,95` |
| `googleKeyEnv` | Name of a host environment variable used for the Google key. | `src/settings-store.ts:44`, `host.ts:99-111` |
| `googleKeyCatalog` | Env Catalog variable name linked to the Google key; empty means manual key source. | `src/settings-store.ts:45`, `server.ts:489-509` |
| `groqBaseUrl` | OpenAI-compatible Groq endpoint; defaults to `https://api.groq.com/openai/v1`. | `src/settings-store.ts:46,98` |
| `groqModel` | Groq transcription model; defaults to `whisper-large-v3-turbo`. | `src/settings-store.ts:47,99` |
| `groqKeyEnv` | Name of a host environment variable used for the Groq key. | `src/settings-store.ts:48`, `host.ts:99-111` |
| `groqKeyCatalog` | Env Catalog variable name linked to the Groq key; empty means manual key source. | `src/settings-store.ts:49`, `server.ts:489-509` |
| `aiPassEnabled` | Boolean enabling the optional AI post-processing pass. | `src/settings-store.ts:50`, `host.ts:221-241` |
| `aiPassTrigger` | Controls when AI post-processing runs: `automatic` (during transcription) or `manual` (composer Improve action); defaults to `automatic`. | `src/settings-store.ts:51,103`, `host.ts:222,572-580` |
| `aiPassMode` | Controls prompt and repair behavior: `terms` or `intent`; defaults to `terms`. | `src/settings-store.ts:52,104`, `host.ts:206-241` |
| `aiPassPrompt` | Custom instruction text for `intent` mode, capped at 8,000 characters; empty string uses the default English prompt. | `src/settings-store.ts:53,105`, `src/ai-pass.ts:69-74` |
| `aiPassBaseUrl` | OpenAI-compatible text endpoint; defaults to `https://api.openai.com/v1`. | `src/settings-store.ts:54,106` |
| `aiPassModel` | Text model name; empty by default, so the pass is not configured. | `src/settings-store.ts:55,107` |
| `aiPassKeyEnv` | Name of a host environment variable used for the AI-pass key. | `src/settings-store.ts:56`, `host.ts:99-111` |
| `aiPassKeyCatalog` | Env Catalog variable name linked to the AI-pass key; empty means manual key source. | `src/settings-store.ts:57`, `server.ts:489-509` |
| `saveRecordings` | Boolean controlling retention of original audio files. Defaults to `true`. | `src/settings-store.ts:58,110`, `host.ts:415-425` |
| `keepDays` | Integer retention window in days, from 0 to 3650; zero disables cleanup. | `src/settings-store.ts:59,111`, `host.ts:179-193` |
| `hotkeyEnabled` | Boolean enabling the non-Windows dictation hotkey; defaults to `true`. | `src/settings-store.ts:60,112` |
| `hotkeyCode` | Non-Windows keyboard event code to match; defaults to `AltRight`. | `src/settings-store.ts:61,113` |
| `hotkeyAlt` | Boolean requiring Alt/Option modifier for non-modifier hotkeys. | `src/settings-store.ts:62,114`, `src/frontend/hotkey.ts:98-107` |
| `hotkeyCtrl` | Boolean requiring Control modifier for non-modifier hotkeys. | `src/settings-store.ts:63,115`, `src/frontend/hotkey.ts:98-107` |
| `hotkeyShift` | Boolean requiring Shift modifier for non-modifier hotkeys. | `src/settings-store.ts:64,116`, `src/frontend/hotkey.ts:98-107` |
| `hotkeyMeta` | Boolean requiring Meta/Command modifier for non-modifier hotkeys. | `src/settings-store.ts:65,117`, `src/frontend/hotkey.ts:245-263` |
| `hotkeyWinEnabled`, `hotkeyWinCode` | Windows shortcut enabled flag and keyboard event code; defaults to enabled `ControlRight`. | `src/settings-store.ts:66-67,118-119` |
| `hotkeyWinAlt`, `hotkeyWinCtrl`, `hotkeyWinShift`, `hotkeyWinMeta` | Required modifier flags for a Windows shortcut; all default to false. | `src/settings-store.ts:68-71,120-123` |
| `autoSend` | Boolean enabling automatic composer submission after dictation delivery; defaults to `false`. | `src/settings-store.ts:72,124` |
| `silenceStopSeconds` | Seconds of post-speech silence before automatically stopping dictation (`0`–`10`, UI presets `0`, `1`, `1.5`, `2`, `2.5`, `3`, `5`); `0` disables auto-stop and is the default. | `src/settings-store.ts:73,125`, `app.tsx:100-108` |

**Keys and invariants:** The storage key is `settings`. Unknown keys are ignored; known keys are validated independently during reads and merged with defaults (`server.ts:164-175`, `src/settings-store.ts:136-154`). `sanitizePatch` keeps only keys present in defaults, then validates the remaining partial object. If that object fails schema validation it returns `{}`; a patch containing only unknown keys becomes an empty validated object (`src/settings-store.ts:157-166`).

**Writers and readers:** The plugin server writes settings from page RPC and CLI config; server code reads them to construct host config and resolve machine selection (`server.ts:164-175`, `server.ts:489-509`, `server.ts:672-699`).

### Host configuration

**Purpose:** Hold the latest applied recognition config in `<host-data-dir>/config.json` (`src/paths.ts:8-21`). It contains recognition settings, provider endpoints/model names, AI post-processing options, secret placeholders, and retention switches as validated by `voiceConfigSchema` (`src/contract.ts:16-68`).

| Field | Meaning | Evidence |
|---|---|---|
| `engine`, `machine`, `whisperModel`, `language`, `uiLanguage` | Selected engine, machine label, Whisper repository, language setting, and host error language (`"en"` default). | `src/contract.ts:18-29` |
| `vocabulary`, `vocabularyRepair`, `vocabularyPrompt` | Vocabulary source and whether repair/prompting runs. | `src/contract.ts:30-32` |
| `cleanupFillers`, `cleanupQuotes` | Text cleanup options. | `src/contract.ts:33-34` |
| `cloud.openaiBaseUrl` | OpenAI-compatible endpoint for transcription. | `src/contract.ts:36-42` |
| `cloud.openaiModel` | OpenAI transcription model identifier. | `src/contract.ts:36-42` |
| `cloud.openaiApiKey` | Secret placeholder, overlaid from host secrets for use. | `src/contract.ts:36-42`, `host.ts:130-143` |
| `cloud.openaiKeyEnv` | Environment variable name resolved on the recognition host. | `src/contract.ts:36-42`, `host.ts:99-111` |
| `cloud.googleBaseUrl` | Google API endpoint. | `src/contract.ts:43-46` |
| `cloud.googleModel` | Google model identifier. | `src/contract.ts:43-46` |
| `cloud.googleApiKey` | Secret placeholder, overlaid from host secrets for use. | `src/contract.ts:43-46`, `host.ts:130-143` |
| `cloud.googleKeyEnv` | Environment variable name resolved on the recognition host. | `src/contract.ts:43-46`, `host.ts:99-111` |
| `cloud.groqBaseUrl` | OpenAI-compatible Groq endpoint. | `src/contract.ts:47-50` |
| `cloud.groqModel` | Groq transcription model identifier. | `src/contract.ts:47-50` |
| `cloud.groqApiKey` | Secret placeholder, overlaid from host secrets for use. | `src/contract.ts:47-50`, `host.ts:130-143` |
| `cloud.groqKeyEnv` | Environment variable name resolved on the recognition host. | `src/contract.ts:47-50`, `host.ts:99-111` |
| `aiPass.enabled` | Boolean enabling the AI text pass. | `src/contract.ts:53-55` |
| `aiPass.trigger` | `automatic` or `manual` (`"automatic"` default). | `src/contract.ts:56` |
| `aiPass.mode` | `terms` or `intent` (`"terms"` default). | `src/contract.ts:57` |
| `aiPass.prompt` | Custom intent instructions up to 8,000 characters (`""` default). | `src/contract.ts:58` |
| `aiPass.baseUrl` | OpenAI-compatible endpoint for the text pass. | `src/contract.ts:59` |
| `aiPass.model` | Model identifier for the text pass. | `src/contract.ts:60` |
| `aiPass.apiKey` | Secret placeholder; actual key overlays from host secrets. | `src/contract.ts:61`, `host.ts:130-143` |
| `aiPass.keyEnv` | Host environment variable name for the text-pass key. | `src/contract.ts:62`, `host.ts:99-111` |
| `saveRecordings`, `keepDays` | Whether audio is retained and the recording age threshold. | `src/contract.ts:65-66` |

**Writers and readers:** `applyConfig` writes this file on connected hosts; transcription and manual `improveText` read it and overlay separate secret values (`server.ts:252-269`, `host.ts:482-499`, `host.ts:113-143`). API key values are blanked when the server constructs this config (`server.ts:204-245`).

### Host secrets

**Purpose:** Store four provider secret values in `<host-data-dir>/secrets.json`: `openaiApiKey`, `googleApiKey`, `groqApiKey`, and `aiPassApiKey` (`src/secret-store.ts:11-13`, `src/paths.ts:11-12`).

| Field | Meaning | Evidence |
|---|---|---|
| `openaiApiKey` | OpenAI transcription credential. | `src/secret-store.ts:11-13`, `server.ts:41-46` |
| `googleApiKey` | Google transcription credential. | `src/secret-store.ts:11-13`, `server.ts:41-46` |
| `groqApiKey` | Groq transcription credential. | `src/secret-store.ts:11-13`, `server.ts:41-46` |
| `aiPassApiKey` | Optional AI text-pass credential. | `src/secret-store.ts:11-13`, `server.ts:41-46` |

Values are non-empty strings when present. Empty writes delete a key. The file is mode `0600` after each write (`src/secret-store.ts:15-34`, `src/secret-store.ts:36-53`). Plugin server methods write; host transcription, text improvement, and status methods read (`host.ts:455-472`, `host.ts:130-143`).

### Transcription history

**Purpose:** Append successful transcription records to `<host-data-dir>/history.jsonl` (`src/paths.ts:18-19`, `host.ts:244-264`).

| Field | Meaning | Evidence |
|---|---|---|
| `id` | Random UUID for the history record. | `src/contract.ts:84-94`, `host.ts:389-397` |
| `createdAt` | ISO timestamp created after successful recognition. | `src/contract.ts:87`, `host.ts:389-397` |
| `engine` | Engine ID used for this request. | `src/contract.ts:88`, `host.ts:381-397` |
| `durationMs` | Elapsed milliseconds measured inside `runTranscription`; not audio duration. | `src/contract.ts:89`, `host.ts:283,381-397` |
| `audioPath` | Saved recording path or `null` if no retained file exists. | `src/contract.ts:90`, `host.ts:389-397` |
| `rawText` | Recognizer text before vocabulary repair, cleanup, and automatic AI pass. | `src/contract.ts:91`, `host.ts:366-397` |
| `text` | Final returned text after post-processing. | `src/contract.ts:92`, `host.ts:378-397` |

**Lifecycle:** History is append-only in this code. It is written only after non-empty transcription succeeds (write errors are swallowed inside `appendHistory`); malformed JSONL lines are skipped on reads; the read method returns the latest requested records in reverse order (`host.ts:244-264`, `host.ts:389-398`, `host.ts:544-561`). No history cleanup job exists in the package.

### Recordings and transcript sidecars

**Purpose:** Store audio under `<host-data-dir>/recordings/YYYY-MM-DD/` using a UTC date and a time/UUID filename (`src/paths.ts:13-15`, `host.ts:165-177`).

| Data | Meaning | Evidence |
|---|---|---|
| Audio file | Original browser audio with MIME/name-derived extension. | `host.ts:156-177`, `host.ts:402-425` |
| Temporary audio file | When recording retention is off or saving the recording fails, the host writes the decoded audio under the host runtime's `tempDir` using a random UUID and derived extension. | `host.ts:402-425` |
| `<audio-path>.txt` | Final text written next to retained audio after successful transcription. | `host.ts:255-263` |
| Day directory | UTC date parsed by cleanup for age comparison. | `host.ts:165-172`, `host.ts:183-191` |

Retained recording files are attempted before transcription only when `saveRecordings` is true. If recording creation fails or retention is disabled, the host writes a temporary audio file and passes it to transcription; `audioPath` in history can then be null. Pruning runs after successful transcription and removes complete dated recording directories older than `keepDays`; zero disables that pruning (`host.ts:161-193`, `host.ts:389-398`, `host.ts:415-425`). The transcription handler contains no explicit deletion for the temporary audio file (`host.ts:402-447`).

### Model caches and engine runtime files

Model files use the recognition host user's Hugging Face or GigaAM cache, while environments, embedded Python assets, config, sockets, logs, history, and recordings are under the plugin host data directory (`src/model-store.ts:9-18`, `src/paths.ts:8-21`).

| File/collection | Meaning and lifecycle | Evidence |
|---|---|---|
| Whisper cache | Hugging Face repository directory derived from the configured model ID. | `src/model-store.ts:9-18`, `src/model-store.ts:48-61` |
| GigaAM cache | `<home>/.cache/gigaam`, listed as model `GigaAM v3`. | `src/model-store.ts:15-17`, `src/model-store.ts:64-72` |
| `venv-<engine>/` | One Python environment path per engine; local engines install their dependencies there. | `src/paths.ts:19-20`, `src/setup.ts:99-115` |
| `voiced-<engine>.sock`, `voiced-<engine>.log` | Per-engine local daemon socket and log paths. | `src/paths.ts:15-18` |
| `python/` | Materialized embedded engine and download scripts. | `src/paths.ts:13`, `scripts/embed-assets.mjs:8-29`, `host.ts:32-40` |

`downloadModel` and the Python download script write model data; `listModels` scans recognized Whisper/GigaAM cache directories and reports size/active state (`host.ts:582-622`, `src/model-store.ts:42-75`). Deleting a local model stops its daemon first; cloud engines have no model cache (`host.ts:582-608`, `host.ts:624-629`, `src/model-store.ts:10-18`).

### Browser composer drafts

**Purpose:** Reconcile transcript insertion with BB's own composer draft keys in browser `localStorage` (`src/frontend/global-voice-session.ts:83-109`). New-thread drafts use `bb.promptbox.contents-draft-3`; thread drafts use project/thread variants and an unscoped fallback key (`src/frontend/global-voice-session.ts:83-109`).

The draft object preserves `attachments` and optional `mentions`, updates `text`, dispatches a `storage` event, and inserts transcript text at the remembered caret where one is available (`src/frontend/global-voice-session.ts:583-686`, `src/frontend/composer-insert.ts:22-44`). BB's prompt box owns normal draft editing; the plugin reads/writes draft keys during fallback dictation delivery and does not synchronize them through plugin RPC (`src/frontend/global-voice-session.ts:583-686`).

### Browser hotkey snapshot

**Purpose:** Keep `publishHotkeyConfig` and `readPublishedHotkeyConfig` snapshots synchronized via `localStorage` (`src/frontend/hotkey.ts:417-437`) under `HOTKEY_STORAGE_KEY` (`bb-plugin-voice-input.hotkey`, `src/frontend/hotkey.ts:4-5`).

| Field | Meaning | Evidence |
|---|---|---|
| `enabled` | Whether the published browser shortcut is active in `VoiceHotkeyConfig`. | `src/frontend/hotkey.ts:9-16` |
| `code` | Keyboard event code for the trigger in `VoiceHotkeyConfig`. | `src/frontend/hotkey.ts:9-16` |
| `alt`, `ctrl`, `shift`, `meta` | Required modifier flags in `VoiceHotkeyConfig`. | `src/frontend/hotkey.ts:9-16` |

The settings page publishes this copy after loading or saving hotkey settings; the interceptor reads it and listens for the accompanying custom event (`app.tsx:498-503,540-544`, `src/frontend/hotkey.ts:349-365`). The BB plugin KV setting remains the settings source of truth (`server.ts:164-175`). Windows and non-Windows values use separate field families, and platform detection selects which family the browser reads and writes (`src/frontend/hotkey.ts:44-53`, `src/frontend/hotkey.ts:149-205`).

### Browser dictation behavior snapshot

**Purpose:** Mirror server-stored `autoSend` and `silenceStopSeconds` settings in browser `localStorage` key `bb.voice-input.dictation-behavior` (`src/frontend/dictation-behavior.ts:15-41`).

| Field | Meaning | Evidence |
|---|---|---|
| `autoSend` | Boolean allowing safe auto-submission of dictated transcripts (`false` default). | `src/frontend/dictation-behavior.ts:5-13,21` |
| `silenceStopSeconds` | Post-speech silence duration in seconds, clamped to `0`–`10` (`0` default). | `src/frontend/dictation-behavior.ts:5-13,22` |

`VoiceInputSettings` (`app.tsx:456`) calls `publishDictationBehavior` with `dictationBehaviorFromSettings(state.settings)` (`app.tsx:498-503`) to write `DICTATION_BEHAVIOR_STORAGE_KEY` and dispatch `DICTATION_BEHAVIOR_EVENT` (`src/frontend/dictation-behavior.ts:15-32`). `GlobalVoiceSession` initializes `behavior` via `readDictationBehavior()` (`src/frontend/global-voice-session.ts:111-128`), refreshes `behavior` on recording start (`src/frontend/global-voice-session.ts:256`), and checks `this.behavior.autoSend` in `stopAndTranscribe` (`src/frontend/global-voice-session.ts:395-406`), while `globalVoiceSession.setBehavior` updates it from `detail` or `readDictationBehavior()` on behavior events (`src/frontend/voice-interceptor.ts:406-407`).

### In-memory dictation settings and manual improvement tracking

**Purpose:** Track confirmed server AI-pass configuration (`aiPassEnabled`, `aiPassTrigger`, `aiPassMode`, `ready`, and generation counters) and per-composer manual `Improve / Undo` state in browser memory without sending drafts unless triggered (`src/frontend/dictation-settings.ts:7-66`, `src/frontend/manual-improvement.ts:40-71`).

These structures exist only in the active browser tab: tab reload discards `ManualImprovement` fragment ranges and undo snapshots, while server-confirmed AI setting changes increment `generation` and invalidate prior manual improvement entries (`src/frontend/dictation-settings.ts:37-52`, `src/frontend/manual-improvement.ts:40-55`).

## Status transitions

| Field | From → to | Function and condition |
|---|---|---|
| Dictation session `state` | `idle → recording` | `GlobalVoiceSession.startRecording` after trigger; microphone failure returns to idle (`src/frontend/global-voice-session.ts:250-264`, `src/frontend/global-voice-session.ts:375-393`). |
| Dictation session `state` | `recording → transcribing` | `stopAndTranscribe` after a stop trigger (`src/frontend/global-voice-session.ts:395-413`). |
| Dictation session `state` | `transcribing → idle` | Result, empty audio, or failure (`src/frontend/global-voice-session.ts:436-445`, `src/frontend/global-voice-session.ts:505-525`). |
| Manual improvement `status` | `idle → busy → done` or `preview` | `ManualImprovement` runs `improveDictation` over the latest fragment; unchanged draft enters `done` with `undo`, while concurrent fragment edits enter `preview` (`Apply / Keep`) (`src/frontend/manual-improvement.ts:5-16`). |
| Engine `detail` | `not-installed`, `needs-key`, `broken:<message>`, or `ready` | `engineReady` derives cloud state from key presence and local state from virtualenv/package import (`src/setup.ts:129-153`). |
| Model download `state` | `downloading → done` or `downloading → error` | Host emits progress/done/error events from the Python downloader (`src/contract.ts:222-235`, `host.ts:582-608`, `python/download.py:126-146`). |
| Model record `active` | Computed on each read: true for a Whisper item whose model matches `config.whisperModel`, or any GigaAM item while `config.engine` is `gigaam`; false otherwise. | `listModels` handler (`host.ts:610-622`). |

## Invariants and ownership

- BB server settings own user choices; the recognition host owns runtime config and secret values (`server.ts:164-175`, `server.ts:204-245`, `src/paths.ts:8-21`).
- Secret values never travel in config pushed to hosts as ordinary settings; the server writes them through the `setSecret` method (`server.ts:204-245`, `server.ts:489-509`).
- History references an audio file by path only when one was retained; the history row does not embed audio bytes (`host.ts:244-264`, `host.ts:389-397`).
- Recording retention does not delete history JSONL entries or model caches (`host.ts:179-193`, `src/paths.ts:18-20`).

## Retention and cleanup

Successful transcription appends history and then prunes recording date directories. `keepDays <= 0` exits before scanning; positive values compare parsed directory dates with the millisecond threshold (`host.ts:179-193`, `host.ts:389-398`). The package contains no history compaction task. The `deleteModel` RPC stops the selected engine daemon before asking the model store to remove the selected cache path (`host.ts:624-629`, `src/model-store.ts:82-92`).

<!-- lane-pilot:backlinks -->
## Referenced by

- [Architecture](architecture.md)
- [BB Voice Input — Overview](overview.md)
