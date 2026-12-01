[← Architecture](architecture.md) · [Back to README](../README.md) · [Development and Testing →](development.md)

# API Reference

The plugin does not publish its own REST API. It implements BB interfaces: plugin page RPC, recognition machine RPC, an AI service and CLI commands. All RPC inputs and outputs are validated with Zod schemas; extra fields are rejected before the handler runs.

## AI Service `local-voice`

| Property | Value |
|----------|-------|
| Registration | `bb.experimental_aiServices.register` via `registerCompatibleAiService` |
| Enabling | `bb settings ai-services set voice local-voice` |
| Input | a BB audio file and a `hint` |
| Result | the recognized text; on failure an exception with the error text is thrown |

Internally the service takes the same path as `transcribeAudio`: cloud on the server when the key comes from Env Catalog, otherwise `transcribeDirect` on the machine.

## Plugin Page RPC

The `rpcContract` contract is declared in `server.ts`. BB defines the method paths; the browser calls them at `POST /api/v1/plugins/voice-input/rpc/<method>`.

| Method | Caller | Purpose |
|--------|--------|---------|
| `state` | settings page | machine, engines, settings, "key is set" flags, models and download progress |
| `envKeys` | settings page | names of matching environment variables on the machine, without values |
| `catalogKeys` | settings page | whether Env Catalog is available and which names it has |
| `setupEngine` | settings page | `{ engine }` — install an engine |
| `downloadEngineModel` | settings page | `{ engine }` — download a model |
| `diskModels` | settings page | models on the machine's disk |
| `deleteEngineModel` | settings page | `{ engine, model }` — delete a model and return the freed size |
| `updateSettings` | settings page | settings change; keys are written to the machine, not returned |
| `uiLanguage` | browser dictation | the saved interface language |
| `transcribeAudio` | browser dictation (fallback) | base64 audio, MIME type, file name, interface language → `{ ok, text, rawText?, error }` |
| `improveText` | Improve button | `{ text, uiLanguage? }` → `{ ok, text, error }` |

`transcribeAudio` and `improveText` do not throw: an error comes back in the `error` field with `ok: false`. `improveText` runs on the server when the server knows the AI pass key, otherwise on the machine with a 40-second timeout.

## Recognition Machine RPC

The `managementContract` contract is declared in `src/contract.ts`; `hostContract` in `src/host-contract.ts` is an alias for it. Only the plugin server calls these methods, through `host.call`.

| Method | Purpose |
|--------|---------|
| `identify` | host name and platform of the machine |
| `applyConfig` | save the config and stop stale daemons |
| `setup` | install an engine, optionally from scratch |
| `status` | Python and `ffmpeg` paths, data folder, engine status, number of recordings |
| `downloadModel` | download a model; progress arrives through the `modelProgress` signal |
| `envKeys` | names of non-empty environment variables that look like keys |
| `setSecret` | write one of the four keys (`aiPassApiKey`, `openaiApiKey`, `googleApiKey`, `groqApiKey`) |
| `secretsStatus` | which keys are set, without values |
| `listModels` / `deleteModel` | models on disk and their deletion |
| `transcribeFile` | transcribe a file that is already on the machine |
| `transcribeDirect` | transcribe base64 audio from the browser or the AI service → `{ ok, text, rawText?, error }` |
| `improveText` | on-demand AI editing of text |
| `historyList` | the last 1–200 history entries |

## History Entry

Every successful transcript on the machine appends a line to `history.jsonl`:

| Field | Description |
|-------|-------------|
| `id` | entry identifier |
| `createdAt` | creation time |
| `engine` | engine |
| `durationMs` | recognition duration |
| `audioPath` | path to the saved recording or `null` |
| `rawText` | text before processing |
| `text` | final text |

## Local Daemon Protocol

The machine and the daemon exchange JSON lines over a Unix socket:

```json
{"op": "transcribe", "...": "request parameters"}
{"op": "ping"}
{"op": "shutdown"}
```

On error the daemon replies `{ "ok": false, "code": "request_failed", "message": "..." }`.

## See Also

- [CLI Commands](cli.md) — commands built on these methods
- [Architecture](architecture.md) — how the runtimes are connected
- [Configuration](configuration.md) — the fields `updateSettings` changes
