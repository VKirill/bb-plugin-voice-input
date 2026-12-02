[← Dictation and Text Processing](usage.md) · [Back to README](../README.md) · [CLI Commands →](cli.md)

# Configuration

All settings are changed on the **Voice Input** plugin page in BB or with `bb voice-input config <key> <value>`. The page is available in eight languages.

## Recognition Engines

| Engine | Where it runs | Requirements |
|--------|---------------|--------------|
| `whisper` (default) | locally, `mlx-whisper` | macOS on Apple Silicon, Python 3, `ffmpeg` |
| `gigaam` | locally, GigaAM v3 (PyTorch) | Python 3, `ffmpeg`; the model is built for Russian speech |
| `groq` | cloud, OpenAI-compatible API | Groq key |
| `openai` | cloud | OpenAI key |
| `google` | cloud, Gemini API | Google key |

Local engines do not send audio outside the machine. Engines the machine cannot run are greyed out on the plugin page with the reason: for example, a Linux server offers only the cloud ones.

Whisper models to choose from: `large-v3 4-bit` (default, faster), `large-v3` (full accuracy), `turbo`.

## Recognition Machine

The `machine` setting defines where recognition runs. An empty value (the default) means automatic selection among the connected machines:

1. the machine with the same host name as the BB server;
2. otherwise the first macOS machine;
3. otherwise the first connected machine.

CLI commands accept `--machine <name>`; otherwise they use the saved `machine` value.

## Interface Language

Settings, recording controls, notifications and plugin error messages are translated into English, Russian, Portuguese, Spanish, German, French, Chinese and Japanese.

- New installations follow the BB interface language (`uiLanguage: auto`, **Same as BB** on the page). You can choose a language explicitly; an existing choice is preserved.
- Regional codes such as `pt-BR` and `ru-RU` use the translation of the base language; unsupported languages use English.
- The interface language travels with the recognition request and does not change the saved config.
- The speech language (`language`) is a separate setting.
- Technical messages from third-party services may stay in their original language.

## Cloud Provider Keys

| Key source | Where it is stored | Where cloud recognition runs |
|------------|--------------------|------------------------------|
| Env Catalog (pick from the list on the plugin page) | on the BB server in Env Catalog; a copy is delivered to the machine | **on the BB server** — no machine needed |
| Key typed into the settings | `secrets.json` on the machine, mode `0600` | on the recognition machine |
| Machine environment variable (`*KeyEnv`) | the process environment on the machine | on the recognition machine |

Key selection rules:

- If an environment variable is set for the engine (`openaiKeyEnv`, `groqKeyEnv`, `googleKeyEnv`, `aiPassKeyEnv`), the machine takes the key **only from it**.
- The plugin page offers only variable names ending in `KEY`, `TOKEN`, `SECRET` or `API`; their values are never exposed.
- One key serves both the engine and the AI pass when their API address is the same. There is no need to enter it twice.
- Key values are never returned to the page: it sees only a "key is set" flag.

## All Settings

### Recognition and Vocabulary

| Key | Default | Description |
|-----|---------|-------------|
| `engine` | `whisper` | recognition engine |
| `machine` | `""` | recognition machine; empty means automatic selection |
| `whisperModel` | `large-v3 4-bit` | Whisper model |
| `language` | `auto` | speech language: `auto`, `ru`, `en`, `de`, `fr`, `es`, `pt`, `it` |
| `uiLanguage` | `auto` | interface language: `auto` (same as BB) or `en`, `ru`, `pt`, `es`, `de`, `fr`, `zh`, `ja` |
| `vocabulary` | `""` | term vocabulary |
| `vocabularyPrompt` | `true` | pass the vocabulary to the engine as a hint |
| `vocabularyRepair` | `true` | repair garbled terms using the vocabulary |
| `cleanupFillers` | `true` | remove filler words |
| `cleanupQuotes` | `true` | fix quotes and spacing |

### Cloud Providers

| Key | Default |
|-----|---------|
| `openaiBaseUrl` / `openaiModel` | `https://api.openai.com/v1` / `gpt-4o-transcribe` |
| `groqBaseUrl` / `groqModel` | `https://api.groq.com/openai/v1` / `whisper-large-v3-turbo` |
| `googleBaseUrl` / `googleModel` | `https://generativelanguage.googleapis.com` / `gemini-3.5-transcribe` |
| `openaiKeyEnv`, `groqKeyEnv`, `googleKeyEnv` | `""` — name of the machine environment variable holding the key |
| `openaiKeyCatalog`, `groqKeyCatalog`, `googleKeyCatalog` | `""` — name of the Env Catalog entry |

### AI Pass

| Key | Default | Description |
|-----|---------|-------------|
| `aiPassEnabled` | `false` | enable the AI pass |
| `aiPassTrigger` | `automatic` | `automatic` or `manual` (Improve button) |
| `aiPassMode` | `terms` | `terms` or `intent` |
| `aiPassPrompt` | `""` | custom instruction for `intent`, up to 8000 characters |
| `aiPassThreadContext` | `false` | send thread context to the model; `intent` mode only, see [Thread Context](usage.md#thread-context) |
| `aiPassContextMessages` | `6` | how many recent thread messages to include, 0–20 |
| `aiPassContextDraft` | `true` | include the draft before the cursor |
| `aiPassBaseUrl` | `https://api.openai.com/v1` | OpenAI-compatible API address |
| `aiPassModel` | `""` | model; while it is empty, the AI pass does not run |
| `aiPassKeyEnv`, `aiPassKeyCatalog` | `""` | key source, same as for providers |

### Dictation and Recordings

| Key | Default | Description |
|-----|---------|-------------|
| `hotkeyEnabled`, `hotkeyCode` | `true`, `AltRight` | hotkey on macOS and other systems |
| `hotkeyAlt`, `hotkeyCtrl`, `hotkeyShift`, `hotkeyMeta` | `false` | required modifiers |
| `hotkeyWinEnabled`, `hotkeyWinCode` | `true`, `ControlRight` | hotkey on Windows |
| `hotkeyWinAlt`, `hotkeyWinCtrl`, `hotkeyWinShift`, `hotkeyWinMeta` | `false` | modifiers on Windows |
| `silenceStopSeconds` | `0` | stop on silence, 0–10 s; `0` means off |
| `autoSend` | `false` | auto-send after insertion |
| `sendOnEnterDuringTranscription` | `false` | `Enter` and `Escape` control an active recording, see [Keys During Dictation](usage.md#keys-during-dictation) |
| `holdSpace` | `false` | hold Space in the composer to dictate, see [Hold Space to Dictate](usage.md#hold-space-to-dictate) |
| `holdSpaceAnywhere` | `false` | hold Space to dictate also when nothing has focus |
| `spaceHoldDelayMs` | `300` | how long Space must be held before recording starts, 150–1000 ms |
| `spaceEnterSend` | `false` | `Enter` while holding Space sends the message |
| `saveRecordings` | `true` | keep the original recordings on the machine |
| `keepDays` | `14` | how many days to keep recordings, 0–3650; `0` means never delete |

A settings change is validated as a whole: if even one field in the change is invalid, none of them is saved. After saving, the server pushes the config to the connected machines without key values.

## Where Data Is Stored

| Data | Location |
|------|----------|
| Settings | the plugin KV store on the BB server |
| Last applied config | `config.json` in the plugin data folder on the machine |
| Keys | `secrets.json` in the same folder, mode `0600` |
| Recordings | `recordings/` in the same folder; deleted according to `keepDays` after a successful recognition |
| Transcript history | `history.jsonl` in the same folder; not cleared together with recordings |
| Engine environments and daemons | `venv-<engine>/`, `voiced-<engine>.sock`, `voiced-<engine>.log` in the same folder |
| Whisper models | `~/.cache/huggingface/hub/` of the machine user |
| GigaAM models | `~/.cache/gigaam/` of the machine user |

Cloud recognitions on the BB server (with a key from Env Catalog) keep no history and save no recordings.

## See Also

- [Dictation and Text Processing](usage.md) — how the settings affect dictation
- [CLI Commands](cli.md) — `bb voice-input config` and other commands
- [Architecture](architecture.md) — why settings and keys are stored in different places
