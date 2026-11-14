---
title: Transcription and text processing
type: component
created: 2026-10-01
updated: 2026-11-14
status: active
confidence: high
tags: [transcription, engines, text-processing]
sources:
  - host.ts
  - server.ts
  - src/contract.ts
  - src/paths.ts
  - src/setup.ts
  - src/cloud.ts
  - src/vocabulary.ts
  - src/term-repair.ts
  - src/cleanup.ts
  - src/ai-pass.ts
  - src/ai-pass-prompts.ts
  - src/ai-pass-guard.ts
  - src/providers.ts
  - python/voiced.py
  - python/engines.py
  - src/daemon.ts
---
# Transcription and text processing

TL;DR: The recognition host reads a saved or temporary audio file, dispatches to a local Python engine or cloud provider, processes the returned text, records history, and returns the final text (`host.ts:278-400`).

## Purpose

This page describes the recognition pipeline behind `registerCompatibleAiService` (`AI_SERVICE_ID`, `server.ts:559-583`, `src/contract.ts:237`) and the host's `transcribeDirect` / `improveText` handlers (`host.ts:563-580`). The available engines are `whisper`, `gigaam`, `openai`, `google`, and `groq` (`src/contract.ts:10`).

## How it works

1. The host reads `config.json`, overlays provider secrets from `secrets.json`, decodes base64 audio, and chooses a filename extension from the supplied filename or MIME type (`host.ts:113-143`, `host.ts:402-425`).
2. If recording retention is enabled, it writes the source audio under a UTC date directory; otherwise it writes a temporary file (`host.ts:165-177`, `host.ts:415-425`).
3. The host parses the vocabulary and builds an optional recognition hint capped at 800 characters only when `vocabularyPrompt` is true, ignoring caller `args.prompt` (`host.ts:64-66`, `host.ts:287-290`).
4. OpenAI and Groq use the OpenAI-compatible `/audio/transcriptions` endpoint (`OPENAI_PROMPT_LIMIT` slices trailing prompt characters to 896 and error text names `"Groq"` or `"OpenAI"`); Google uses Files API plus Interactions for models whose names contain `transcribe`, and inline `generateContent` for other models (`host.ts:291-345`, `src/cloud.ts:62-97`, `src/cloud.ts:106-210`).
5. Local engines call `ensureDaemon` before sending a `transcribe` request over the engine socket. The daemon lifecycle and its startup failures are detailed below (`host.ts:346-367`, `src/daemon.ts:122-165`).
6. If the result exactly repeats the normalized vocabulary hint, it is cleared. Then deterministic vocabulary repair and cleanup run; cleanup first shortens stretched words, removes language-specific fillers, and repairs punctuation left around removed fillers. The optional AI pass runs automatically during transcription only when enabled, set to `automatic`, a model is set, and a key resolves; [intent mode and manual Improve/Undo](intent-postprocessing.md) are documented separately (`host.ts:370-380`, `host.ts:196-242`, `src/cleanup.ts:35-49`).
7. Empty post-processed text becomes a request failure. Success appends one JSONL history row, writes a `.txt` sidecar when a saved recording exists, and prunes expired recording directories (`host.ts:244-264`, `host.ts:381-400`).

## Modes

| Engine | Execution and prerequisites | Audio destination / output behavior | Evidence |
|---|---|---|---|
| `whisper` | Local `mlx-whisper` in its own Python environment; setup checks Python 3 and ffmpeg (`src/paths.ts:24-38`, `src/setup.ts:70-123`). | Runs on selected host; model is selected from the Whisper model setting (`host.ts:346-359`). | `python/engines.py:33-66` |
| `gigaam` | Local GigaAM v3, Torch, SoundFile, Silero VAD (`src/paths.ts:32-37`). | Runs on selected host; `_to_wav` converts audio with `ffmpeg` at `GIGAAM_SAMPLE_RATE` (16,000 Hz mono WAV) (`python/engines.py:18,195-210`), and `_split` splits longer audio into chunks capped at `GIGAAM_CHUNK_SECONDS` (22 seconds) (`python/engines.py:17,137-154`). | `python/engines.py:67-77` |
| `groq` | Cloud API key or configured host environment variable (`host.ts:305-327`). | Audio file is sent to the configured OpenAI-compatible base URL (`host.ts:293-330`). | `src/cloud.ts:65-97` |
| `openai` | Cloud API key or configured host environment variable (`host.ts:305-327`). | Audio file is sent to the configured OpenAI-compatible base URL (`host.ts:293-330`). | `src/cloud.ts:65-97` |
| `google` | Google API key or configured host environment variable (`host.ts:331-342`). | Audio is uploaded or sent inline according to model name (`src/cloud.ts:106-210`). | `src/cloud.ts:106-210` |
| Optional AI text pass | Enabled flag, trigger (`automatic`/`manual`), mode (`terms`/`intent`), custom prompt, model, base URL, and resolved key; UI presets are Groq, OpenCode Zen, and OpenAI (`src/contract.ts:53-63`, `src/providers.ts:48-73`). | Runs after deterministic repair and cleanup (or receives `rawText` in `intent` mode) with a 30-second timeout; `terms` applies the word guard while `intent` accepts model output directly (`host.ts:219-241`, `host.ts:65`, `src/ai-pass-guard.ts:25-54`). | `src/ai-pass.ts:48-99` |

### Transcription dispatch and outcomes

`runTranscription` follows this order:

1. Record the start time, parse vocabulary, then build `hint`. When `vocabularyPrompt` is true, `hint` comes from `buildRecognitionPrompt(entries, PROMPT_BUDGET_CHARS)`; when false, `hint` is `null` (caller `args.prompt` is ignored) (`host.ts:283-290`).
2. For OpenAI/Groq/Google, read the audio file and build request metadata. OpenAI and Groq resolve their separate key, endpoint, model, and provider `label` (`"Groq"` or `"OpenAI"`), then call the OpenAI-compatible adapter; Google resolves its key and calls the Gemini adapter. A missing key throws a localized provider or environment-variable error (`host.ts:291-345`).
3. For local engines, ensure the engine daemon and send a `transcribe` request with engine, Whisper model, language, audio path and hint. A response with `ok: false` throws its message; otherwise missing response text becomes an empty string (`host.ts:346-367`).
4. If non-empty output, after removing commas, periods and whitespace and lowercasing, exactly matches the similarly normalized hint, clear it to reject a recognizer echo. Then run post-processing. Empty final text throws the localized no-speech error (`host.ts:370-382`).
5. For non-empty text, create an outcome with engine, elapsed milliseconds, raw text and processed text; append a JSONL history record with a new ID, timestamp and saved audio path; prune expired recording directories; return the outcome (`host.ts:383-400`).

Cloud key, file-read, request, and adapter failures reject the run before history is written. Local daemon startup/call failures and unsuccessful responses also reject before history. Empty processed text rejects as no speech. `appendHistory` catches and ignores file-write errors silently (`host.ts:244-264`), whereas `pruneRecordings` errors propagate and prevent the outcome from returning (`host.ts:179-193`, `host.ts:291-400`).

### Local daemon startup and socket outcomes

`ensureDaemon` first pings the per-engine socket (`isAlive` keeps an already-connected busy daemon alive across a ping timeout instead of treating it as dead). Otherwise it removes a stale socket path, writes embedded Python assets, and checks that the engine's venv Python exists; a missing interpreter throws the localized engine-missing error. It opens the engine log, spawns `voiced.py` detached with the socket path, idle timeout and Hugging Face telemetry disabled, releases the child from the plugin process, and polls liveness every 250 ms until ready. If the 20-second startup deadline expires, it throws an error containing the daemon log path (`src/daemon.ts:91-116`, `src/daemon.ts:122-165`).

`callDaemon` opens a Unix socket, starts the supplied request timeout, writes one JSON line after connect, and buffers bytes until the first newline. It parses only that first response line and ends the connection on success. Timeout destroys the socket and rejects with `timeout`; JSON parse and socket errors reject the call (`src/daemon.ts:42-83`). Startup errors, socket errors, timeout errors and a daemon `{ ok: false }` response all stop the transcription request before post-processing (`host.ts:346-367`). Meanwhile, `voiced.py` handles accepted connections on daemon threads guarded by `_lock`, releases the bound socket only when its inode matches, and unlinks before replying to `shutdown` (`python/voiced.py:66-123`, `python/voiced.py:137-180`).

### Vocabulary repair stages

`repairTerms` returns the input for an empty/blank vocabulary. Otherwise it scans Unicode letter/number words while keeping each preceding separator and final trailing separator. At each position it tries a two-word window before a one-word window. A two-word candidate needs only spaces or hyphens between words, non-empty consonant skeletons, and no one-character first word; joined candidates use exact skeleton equality. A one-word candidate can use the fuzzy matching rules in `replacement`. On a match, the original separator and canonical vocabulary term are emitted; otherwise the original word and separators pass through (`src/term-repair.ts:177-241`).

`skeleton` lowercases characters, transliterates mapped Cyrillic letters, preserves ASCII Latin, ignores all other characters, removes vowels, folds `c` to `k`, and drops repeated adjacent consonants. A word made only of ignored characters or vowels has an empty skeleton (`src/term-repair.ts:49-72`). `replacement` first classifies the input as mixed script, Cyrillic-only, or without Cyrillic; minimum skeleton lengths are 2, 4, and 3. Only Latin vocabulary terms are candidates. Equal skeletons match directly; fuzzy skeleton similarity of at least 0.75 is allowed only for mixed-script inputs of length at least 3 and only for single-word matching. Inputs without Cyrillic need an additional transliterated similarity of at least 0.5. No candidate yields `null`; among matches, the closest term by character length wins (`src/term-repair.ts:132-169`).

`cleanupText` resolves the language from the text or configured language, applies filler removal and quote normalization according to separate booleans, then always collapses spaces and punctuation spacing (`src/cleanup.ts:11-33`, `src/cleanup.ts:66-75`). `removeFillers` first contracts stretched words, applies every language-specific filler pattern, removes punctuation orphaned at the beginning or beside sentence punctuation, and removes duplicate commas; it returns the transformed text even when no pattern matched (`src/cleanup.ts:35-49`). `fixQuotes` replaces paired straight quotes with the configured open/close style and optional narrow spaces, removes a single remaining unmatched quote, and adds a space after a colon only when the next character is neither whitespace nor a digit (`src/cleanup.ts:51-64`).

### Optional AI pass and guard

`runAiPass` skips only when input text is empty or when `mode === "terms"` with an empty vocabulary (`src/ai-pass.ts:48-57`). In `terms` mode it builds the narrow proofreader prompt; in `intent` mode it uses custom prompt text or `DEFAULT_INTENT_PROMPT`, then appends shared anti-injection `OUTPUT_RULES` and sends `{ vocabulary, transcript }` as JSON user data (`src/ai-pass.ts:33-36,58-78`, `src/ai-pass-prompts.ts:1-15`). It posts model, zero temperature, and a 4096 completion-token ceiling to `/chat/completions`. Non-2xx responses throw localized HTTP errors, `readContent` throws if `finish_reason` is `length` or `content_filter` or no string content exists, and empty or reasoning-only responses after `<think>` stripping throw localized empty-response errors (`src/ai-pass.ts:42-46`, `src/ai-pass.ts:83-98`, `src/ai-pass.ts:105-119`).

In `postprocess`, automatic runs (`requireAiPass = false`) catch AI-pass errors, log them, and fall back to deterministic cleanup output, whereas manual runs (`requireAiPass = true`, triggered by `improveText`) propagate configuration or model errors (`host.ts:202-205,219-240`). `intent` mode feeds `rawText` (pre-repair) and keeps the model output unguarded; `terms` mode runs `guardAiPass`, which keeps allowed vocabulary tokens unchanged and restores other tokens whose similarity to an original word is at least 0.6 (`host.ts:221-234`, `src/ai-pass-guard.ts:9-54`).

### Cloud adapter outcomes

`transcribeOpenAi` builds multipart fields for model and audio, adds language unless it is `auto`, and slices any non-empty `prompt` to the last 896 characters (`OPENAI_PROMPT_LIMIT`) (`src/cloud.ts:62,65-80`). It posts to `/audio/transcriptions` with bearer auth under the request timeout. A non-2xx response throws an error prefixed with `credentials.label ?? "OpenAI"`, status, and body text; a successful response without string `text` also throws; otherwise trimmed text is returned (`src/cloud.ts:82-97`).

Google's inline path constructs a transcription-only instruction and includes the optional vocabulary prompt and base64 audio. It posts to the selected model's `generateContent` endpoint with zero temperature; timeout, HTTP errors, and missing candidate text fail the call, while extracted parts are trimmed and returned (`src/cloud.ts:163-210`).

## Business rules

- Supported transcription languages are `auto`, `ru`, `en`, `de`, `fr`, `es`, `pt`, and `it` (`src/contract.ts:13`). The cloud adapters map only `ru` and `en` to provider-specific language codes for the Google Interactions path (`src/cloud.ts:29-37`, `src/cloud.ts:134-142`).
- The recognition vocabulary is parsed into terms; when `vocabularyPrompt` is enabled it forms a hint with an 800-character budget, and caller `args.prompt` is ignored (`src/vocabulary.ts:14-48`, `host.ts:64-66`, `host.ts:287-290`).
- OpenAI/Groq transcription prompts are truncated from the end to `OPENAI_PROMPT_LIMIT = 896` characters (`src/cloud.ts:62,75-77`).
- Deterministic repair only runs when `vocabularyRepair` is enabled and vocabulary entries exist; cleanup receives the `cleanupFillers` and `cleanupQuotes` switches (`host.ts:206-218`).
- Filler removal contracts elongated words before applying filler patterns, then removes orphaned punctuation while retaining a space after sentence punctuation (`src/cleanup.ts:35-49`).
- Automatic AI post-processing runs only when `aiPass.enabled` is true and `aiPass.trigger === "automatic"`. The guard restores unrelated non-vocabulary words only in `terms` mode (`host.ts:219-234`, `src/ai-pass-guard.ts:25-54`).
- API keys resolve from plugin-owned secret values or, when configured, the named environment variable on the recognition host (`host.ts:99-111`, `host.ts:305-342`).
- A provider timeout is converted to the message `timeout`; provider non-2xx responses and payloads without text fail the request (`src/cloud.ts:40-56`, `src/cloud.ts:89-97`, `src/cloud.ts:144-161`).
- The local daemon unloads after 900 seconds idle; `0` disables its idle exit (`host.ts:67-76`, `python/voiced.py:26-27`, `python/voiced.py:137-180`).

## Public API

| Entry | File | Purpose |
|---|---|---|
| `local-voice` compatible AI service (`AI_SERVICE_ID`) | `server.ts:559-583`, `server.ts:537-557` | Registers `transcribe` via `registerCompatibleAiService`, forwarding `audio` through `transcribeFromAudio` to `transcribeDirect`. |
| `transcribeDirect` / `improveText` host handlers | `host.ts:563-580` | Plugin host direct audio transcription and manual AI improvement handlers. |
| `runTranscription` | `host.ts:278-400` | Shared engine, text processing, history, and retention pipeline. |
| `transcribeOpenAi` / `transcribeGemini` | `src/cloud.ts:65-161` | Cloud provider adapters. |
| `repairTerms` / `cleanupText` / `runAiPass` | `src/term-repair.ts:177-241`, `src/cleanup.ts:23-34`, `src/ai-pass.ts:48-99` | Text transformation stages. |

## Failures

- Missing provider key throws a provider-specific setup error; a named but missing host environment variable is identified by name (`host.ts:305-342`).
- A local daemon response with `ok: false` becomes an error; a model result that reduces to empty text fails as “speech not detected” (`host.ts:346-382`).
- Cloud HTTP failures, missing response text, and request timeouts reject the adapter call (`src/cloud.ts:40-56`, `src/cloud.ts:89-97`, `src/cloud.ts:151-161`).
- A failed automatic AI pass is logged and deterministic output is returned (`host.ts:235-239`); manual `improveText` errors are returned as `{ ok: false, text: "", error }` (`host.ts:572-580`).
- The direct host handler maps pipeline failures to `{ ok: false, text: "", error }`; the server's `transcribeAudio` handler catches thrown RPC errors into the same shape (`host.ts:563-570`, `server.ts:520-525`).

## Gotchas

- Google model routing is based on whether the configured model string contains `transcribe` (`src/cloud.ts:106-117`).
- A failed recognition leaves the recording file only when recording retention is enabled and file creation succeeded; history is appended only after a successful non-empty result, and history write failures are silently ignored (`host.ts:165-177`, `host.ts:244-264`, `host.ts:381-398`, `host.ts:415-425`).
- Google audio upload and interaction creation each use the supplied timeout independently (`src/cloud.ts:117-123`, `src/cloud.ts:144-151`).

<!-- lane-pilot:backlinks -->
## Referenced by

- [Architecture](../architecture.md)
- [BB Voice Input — Overview](../overview.md)
