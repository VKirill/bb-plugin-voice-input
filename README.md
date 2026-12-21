# BB Voice Input

> Speech-to-text for BB chat: dictate with a hotkey, recognize locally or in the cloud, get clean text in your draft.

BB Voice Input adds voice dictation to BB. It runs Whisper or GigaAM on a machine you choose, or sends audio to Groq, OpenAI or Google. Transcripts are matched against your term vocabulary, cleaned up and inserted into the composer where recording started.

Requires **BB 0.48.1+ / Plugin SDK 0.6.104+**.

## Quick Start

```sh
npm ci
npm run build
bb plugin install .
bb settings ai-services set voice local-voice
bb voice-input setup
bb voice-input status
```

Local engines need Python 3 and `ffmpeg` on the recognition machine. Cloud engines need a provider key. See [Getting started](docs/getting-started.md) for details.

## Key Features

- **Five engines** — Whisper (MLX) and GigaAM v3 locally, so audio stays on your machine; Groq, OpenAI and Google in the cloud.
- **Pick the machine** — recognition runs on any connected BB machine. With a key from Env Catalog, cloud dictation runs on the BB server even when that machine is offline.
- **Term vocabulary** — garbled names are repaired by matching consonant skeletons, so "Mail X" becomes MLX.
- **Optional AI pass** — strict term repair or contextual editing, automatic or on demand with **Improve / Undo** (`Mod+Shift+U`).
- **Safe dictation** — text goes to the composer where recording started. Tap Send on the recording bar to queue an unchanged draft, or enable automatic sending.
- **Failed recording recovery** — retry or download a failed recording from its original composer without recording it again.
- **Eight interface languages** — English, Russian, Portuguese, Spanish, German, French, Chinese and Japanese.

## Example

Hold the hotkey (right Option on macOS, right Ctrl on Windows), speak, release. Or work from the terminal:

```sh
bb voice-input config engine groq      # switch to a cloud engine
bb voice-input download whisper        # fetch a local model in advance
bb voice-input history 5               # last five transcripts
```

## Screenshots

| Engines and speech language | Vocabulary and AI correction |
| --- | --- |
| ![Engine settings](screenshots/engines.png) | ![Vocabulary settings](screenshots/vocabulary.png) |
| Cloud providers and API keys | Recordings and disk models |
| ![Cloud settings](screenshots/cloud.png) | ![Data settings](screenshots/data.png) |

---

## Documentation

| Guide | Description |
|-------|-------------|
| [Getting started](docs/getting-started.md) | Requirements, installation, first check, rollback |
| [Dictation and text processing](docs/usage.md) | Hotkeys, delivery, auto-send, vocabulary, AI pass |
| [Configuration](docs/configuration.md) | Engines, machine, keys, all settings, data locations |
| [CLI commands](docs/cli.md) | `bb voice-input` reference |
| [Troubleshooting](docs/troubleshooting.md) | Common problems and sharp edges |
| [Architecture](docs/architecture.md) | Runtimes, recording path, local daemon |
| [API reference](docs/api.md) | Plugin RPC, host RPC, AI service |
| [Development](docs/development.md) | Build, tests, change rules |

## Contributors

Thanks to [@masalles](https://github.com/masalles) for the missing-key and recording-interface translations in [PR #1](https://github.com/VKirill/bb-plugin-voice-input/pull/1) and [PR #2](https://github.com/VKirill/bb-plugin-voice-input/pull/2).

Thanks to [@aryadovoy](https://github.com/aryadovoy) for recording-session isolation in [#4](https://github.com/VKirill/bb-plugin-voice-input/pull/4) and contextual/manual editing in [#5](https://github.com/VKirill/bb-plugin-voice-input/pull/5), and to [@pierosavi](https://github.com/pierosavi) for the dictation, touch/hotkey and daemon improvements in [#3](https://github.com/VKirill/bb-plugin-voice-input/pull/3). The latter two proposals were integrated selectively with additional safety checks.

Thanks to [@architawr](https://github.com/architawr) for failed recording recovery and the mobile Send control in [PR #18](https://github.com/VKirill/bb-plugin-voice-input/pull/18).

## Credits and License

Adapted from [Voica](https://voica.ru/), created by Ivan Ushakov. The vocabulary repair algorithm, AI correction prompts, and text cleanup heuristics originate from Voica ([source](https://github.com/Inhum/voica)).

MIT — see [LICENSE](LICENSE).
