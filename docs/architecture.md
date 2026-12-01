[← Troubleshooting](troubleshooting.md) · [Back to README](../README.md) · [API Reference →](api.md)

# Architecture

The plugin runs in three runtimes: on the BB server, on the recognition machine and in the browser. Layer and dependency rules for developers are described in [.ai-factory/ARCHITECTURE.md](../.ai-factory/ARCHITECTURE.md).

## Overview Diagram

```mermaid
flowchart LR
  user([BB user])
  subgraph browser["Browser"]
    app["app.tsx + src/frontend/"]
  end
  subgraph server["BB server"]
    srv["server.ts"]
    catalog[("Env Catalog")]
  end
  subgraph host["Recognition machine"]
    hst["host.ts"]
    daemon["python/voiced.py"]
    files[("config, secrets, recordings, history")]
  end
  cloud["Groq / OpenAI / Google"]

  user --> app
  app -- "plugin RPC" --> srv
  srv -- "host.call" --> hst
  srv -- "key from the catalog" --> catalog
  srv -. "cloud with a catalog key" .-> cloud
  hst -- "JSON over a Unix socket" --> daemon
  hst --> files
  hst -- "HTTPS" --> cloud
```

## Parts and Their Roles

| Part | Runtime | Role |
|------|---------|------|
| `server.ts` | BB server | settings-page RPC, the `local-voice` AI service, the `bb voice-input` commands, settings storage, config delivery to machines, cloud recognition with a key from Env Catalog |
| `host.ts` | recognition machine | engine installation, keys, recognition, `improveText`, history, models on disk |
| `app.tsx` | browser | settings page, the Improve button and `Mod+Shift+U`, starting the recording lifecycle |
| `src/frontend/` | browser | hotkeys, the single recording session on the page, inserting text into the composer |
| `src/pipeline.ts` | server and machine | shared cloud recognition and text processing code |
| `python/voiced.py`, `python/engines.py` | recognition machine | daemon that keeps the Whisper or GigaAM model in memory |

## Directory Structure

```text
bb-plugin-voice-input/
├── server.ts, host.ts, app.tsx   # three entry points, listed in package.json → bb
├── src/
│   ├── contract.ts               # Zod config schema and the machine RPC contract
│   ├── settings-store.ts         # settings and their defaults
│   ├── pipeline.ts               # pipeline: cloud, vocabulary, cleanup, AI pass
│   ├── cloud.ts, ai-pass.ts      # HTTP calls to providers
│   ├── vocabulary.ts, term-repair.ts, cleanup*.ts, ai-pass-guard.ts  # text processing without network
│   ├── daemon.ts, setup.ts, download.ts, model-store.ts, paths.ts, secret-store.ts  # machine only
│   ├── i18n/                     # interface dictionaries, 8 languages
│   └── frontend/                 # browser only
├── components/ui/, lib/, hooks/  # interface components and utilities
├── python/                       # engines and daemon; embedded into src/embedded-assets.generated.ts
├── scripts/embed-assets.mjs      # embeds python/ before the build
├── skills/voice-input/           # the plugin skill for BB agents
└── tests/                        # node:test tests
```

## From Recording to Draft

1. The browser starts recording on the microphone button or the hotkey and remembers the composer where it started.
2. After stopping, the audio is encoded as base64 and sent to the server: through the BB voice service `local-voice` or the fallback `transcribeAudio` RPC request.
3. The server picks the path:
   - a cloud engine, a key from Env Catalog and no environment variable set — the server recognizes it itself via `src/pipeline.ts`;
   - otherwise — it calls `transcribeDirect` on the recognition machine.
4. The machine saves the recording (if enabled), recognizes it in the cloud or with the local daemon and processes the text: vocabulary, cleanup, AI pass. Then it writes the history and deletes old recordings.
5. The text returns to the browser and is inserted into the original composer; when the conditions are met, the message is sent automatically.

## Local Daemon

Loading a model cold takes tens of seconds, so recognition is done by a daemon rather than a one-off process:

- each engine has its own daemon and its own socket `voiced-<engine>.sock` with mode `0600`;
- the protocol is one JSON line per request and one JSON line per response (`transcribe`, `ping`, `shutdown`);
- each connection is served in a separate thread, so `ping` answers immediately while recognitions run one at a time under a shared lock;
- the machine starts the daemon on the first request and waits up to 20 seconds for it to answer;
- switching the engine or the Whisper model stops stale daemons.

## Key Decisions

| Decision | Why |
|----------|-----|
| Settings in the plugin KV store, not in BB's declarative settings | BB renders declarative settings above the plugin page, and the form was duplicated |
| Keys stored on the recognition machine, not in the pushed config | recognition runs on the machine, and the config is a separate channel without secrets |
| Cloud on the server when the key comes from Env Catalog | dictation should not depend on whether the machine is online |
| Trying several AI service registration variants (`src/ai-service-compat.ts`) | SDK versions declare `kinds` differently |

## See Also

- [API Reference](api.md) — RPC methods and the voice service
- [Configuration](configuration.md) — where data is stored
- [Development and Testing](development.md) — building and verifying changes
