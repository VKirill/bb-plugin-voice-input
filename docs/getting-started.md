[Back to README](../README.md) · [Dictation and Text Processing →](usage.md)

# Getting Started

Installing the plugin, choosing the voice service, preparing a recognition engine and checking that everything works.

## Requirements

| What | Where | Why |
|------|-------|-----|
| BB `>=0.48.1` and Plugin SDK `>=0.6.104` | BB server | the plugin does not start on older versions |
| Node.js and npm | the machine that builds the plugin | building and installing from source |
| Python 3 and `ffmpeg` | recognition machine | only for the local engines Whisper and GigaAM |
| macOS on Apple Silicon | recognition machine | only for Whisper (`mlx-whisper`) |
| Provider API key | Env Catalog, plugin settings or an environment variable | only for the cloud engines Groq, OpenAI, Google |

The **recognition machine** is a machine connected to BB (BB host) where recognition runs. It can be the BB server machine itself or any other one. How it is chosen is described in [Configuration](configuration.md#recognition-machine).

## Installation

1. Install dependencies and build the plugin. `npm run build` first embeds the files from `python/`, then calls `bb plugin build`:

   ```sh
   npm ci
   npm run build
   ```

2. Install the plugin into BB and select it as the voice service:

   ```sh
   bb plugin install .
   bb settings ai-services set voice local-voice
   ```

3. Pick an engine on the **Voice Input** plugin page in BB or from the terminal.

### Option A: cloud engine

Set the engine and the key on the plugin page (the cloud providers tab). Nothing needs to be installed on the machine.

If the key comes from Env Catalog, the BB server calls the provider itself. Cloud dictation then works even when the recognition machine is offline.

### Option B: local engine

Install the engine on the recognition machine and download the model in advance, so the first dictation does not wait for the download:

```sh
bb voice-input setup whisper
bb voice-input download whisper
```

`setup` installs the engine's Python packages into a separate virtual environment. A ready engine does not mean the model is already downloaded: without `download`, the model is fetched on the first recognition.

For another machine, add `--machine <name>`.

## Verify

1. Check the state of the machine and the engine:

   ```sh
   bb voice-input status
   ```

   The output should list the Python and `ffmpeg` paths (for local engines) and the selected engine with its readiness status.

2. Open the **Voice Input** plugin page in BB: it shows the machine, the engines and the settings.
3. Dictate a short phrase in a BB chat (the microphone button, or right Option on macOS / right Ctrl on Windows). The text should appear in the draft of the chat where recording started.
4. Look at the recent transcripts:

   ```sh
   bb voice-input history 5
   ```

## Rollback

1. Restore the previous voice service: `bb settings ai-services set voice <previous-service-id>`.
2. Install the previous plugin version with the usual `bb plugin install <path>`. The repository has no separate uninstall or version-pinning script.
3. Do not delete the plugin data folder on the recognition machine until you have moved the recordings, history and keys: it is not part of the built package.

## See Also

- [Configuration](configuration.md) — engines, keys, vocabulary and data locations
- [CLI Commands](cli.md) — all `bb voice-input` commands
- [Troubleshooting](troubleshooting.md) — what to do when recognition does not work
