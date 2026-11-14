---
title: BB Voice Input — Project Facts
updated: 2026-11-14
sources:
  - package.json
  - README.md
  - server.ts
  - host.ts
  - app.tsx
  - src/contract.ts
  - src/settings-store.ts
  - src/ai-pass.ts
  - src/ai-pass-prompts.ts
  - src/ai-pass-guard.ts
  - src/paths.ts
  - src/secret-store.ts
  - src/setup.ts
  - src/frontend/voice-interceptor.ts
  - src/frontend/global-voice-session.ts
  - src/frontend/recorder-lifecycle.ts
  - src/frontend/composer-delivery.ts
  - src/frontend/dictation-behavior.ts
  - src/frontend/dictation-settings.ts
  - src/frontend/manual-improvement.ts
  - src/frontend/improvement-actions.tsx
  - python/voiced.py
  - scripts/embed-assets.mjs
  - src/daemon.ts
  - src/embedded-assets.generated.ts
  - src/ai-service-compat.ts
  - src/frontend/hotkey.ts
  - src/frontend/words.ts
  - src/i18n/index.ts
  - src/frontend/composer-insert.ts
  - src/cleanup.ts
  - src/term-repair.ts
  - docs/architecture.md
  - docs/gotchas.md
---
# BB Voice Input — Project Facts

## Identity

- BB plugin package `bb-plugin-voice-input`, version `0.2.19`, requiring BB `>=0.48.1` and `@get-bb/plugin-sdk >=0.6.104` (`package.json:1-8`).
- Registers the `local-voice` AI service, plugin page, composer actions/banners (`Mod+Shift+U`), and `voice-input` CLI group (`package.json:17-27`, `server.ts:559-616`, `app.tsx:1096-1116`).
- Recognition engines: local Whisper/GigaAM; cloud Groq/OpenAI/Google (`src/contract.ts:10`).

## Entry points

- Plugin server: `plugin()` in `server.ts`; creates `bb.hosts.experimental_client` and registers page RPC handlers, `local-voice` AI service, and CLI (`server.ts:164-185`, `server.ts:367-535`, `server.ts:559-763`).
- Host entry: `host.ts`; handles management RPC (`managementContract`), transcription, and manual `improveText` (`host.ts:449-648`).
- Plugin app & settings page: `app.tsx`; registers composer actions/commands (`Mod+Shift+U`), `VoiceInputSettings` (`rpcContract`), and `mountRecorderLifecycle` (`app.tsx:456-575`, `app.tsx:1096-1116`).
- Browser dictation: `src/frontend/recorder-lifecycle.ts`, `src/frontend/voice-interceptor.ts`, `src/frontend/global-voice-session.ts`, `src/frontend/composer-delivery.ts` (`src/frontend/recorder-lifecycle.ts:9-39`, `src/frontend/voice-interceptor.ts:196-284`, `src/frontend/global-voice-session.ts:111-172`).
- Local daemon: `python/voiced.py`; newline-delimited JSON Unix socket server handling clients on daemon threads with `_lock` synchronization and inode-checked socket unlink (`python/voiced.py:66-123`, `python/voiced.py:137-180`). Host lifecycle and socket client: `src/daemon.ts` (`src/daemon.ts:42-83`, `src/daemon.ts:91-176`).

## Critical invariants

- User settings are stored in BB plugin KV; host configuration and secrets are separate files (`server.ts:164-175`, `src/paths.ts:8-21`).
- API key values are excluded from server-pushed config and stored on the recognition host with mode `0600` (`server.ts:204-245`, `src/secret-store.ts:36-53`).
- Config changes stop local daemons no longer matching the selected engine/model (`host.ts:482-499`).
- Transcription builds its hint exclusively from vocabulary when `vocabularyPrompt` is true (`host.ts:287-290`), runs repair/cleanup and optional automatic AI pass, skips word guarding in `intent` mode (`host.ts:206-241`), and appends JSONL history (`host.ts:244-264`, `host.ts:389-398`).
- Browser dictation reads a platform-specific hotkey: Windows uses `hotkeyWin*` fields and defaults to right Control; macOS and other platforms use `hotkey*` fields and default to right Option (`src/frontend/hotkey.ts:26-53`, `src/frontend/hotkey.ts:149-205`, `src/settings-store.ts:112-123`).
- Auto-send skips submission when the draft changes after recording starts or enabled AI editing uses `manual` trigger or `intent` mode (`src/frontend/composer-delivery.ts:58`, `src/frontend/global-voice-session.ts:406`).
- A short hotkey press waits for a second press; if none arrives within 420 ms, it cancels without transcription (`src/frontend/hotkey.ts:4-8`, `src/frontend/hotkey.ts:398-402`).
- Interface text resolves BB's regional language code to one of eight dictionaries; unsupported codes use English (`src/frontend/words.ts:7-10`, `src/i18n/index.ts:13-35`).
- Details and rationale: [Architecture](docs/architecture.md), [Data model](docs/data-model.md).

## Conventions

- Shared contracts and settings validation live in `src/contract.ts`, `src/ai-pass-prompts.ts`, and `src/settings-store.ts` (`src/contract.ts:10-237`, `src/ai-pass-prompts.ts:1-15`, `src/settings-store.ts:21-166`).
- Python assets are embedded by `scripts/embed-assets.mjs` into `EMBEDDED_ASSETS`; the host writes `.py` assets before starting a daemon (`package.json:61-65`, `scripts/embed-assets.mjs:8-29`, `src/embedded-assets.generated.ts:1-7`, `src/daemon.ts:32-39`).
- AI voice-service registration tries the declaration shapes in `src/ai-service-compat.ts` order and throws the last registration error if all fail (`src/ai-service-compat.ts:1-28`).
- Keep API keys out of settings RPC responses; expose configured flags only (`server.ts:415-425`, `src/contract.ts:164-177`).
- Project docs are in `docs/`; feature behavior belongs in the relevant `docs/features/` page.

## Common gotchas

- Local setup requires Python 3 and ffmpeg on the recognition host (`src/setup.ts:79-97`).
- Browser fallback times out at 60 seconds and manual `improveText` at 40 seconds; server-to-host transcription timeout is 10 minutes (`src/frontend/global-voice-session.ts:460-476`, `src/frontend/improvement-actions.tsx:14`, `server.ts:33-37`).
- Recording cleanup does not prune JSONL history, and `appendHistory` errors are ignored silently (`host.ts:179-193`, `host.ts:244-264`, `host.ts:544-561`).
- More: [Gotchas](docs/gotchas.md).

## Useful commands

| Command | Purpose |
|---|---|
| `npm ci` | Install locked package dependencies. |
| `npm run build` | Embed Python assets and build BB plugin bundles (`package.json:61-65`). |
| `npm run typecheck` | Run TypeScript compiler without emitting output (`package.json:64`). |
| `npm test` | Run core tests (`node --test tests/*.test.ts`) (`package.json:65`). |
| `npm run test:host` / `npm run test:server` / `npm run test:ui` | Run host, server, and UI regression test suites (`package.json:66-68`). |
| `bb voice-input status` | Inspect recognition host and engine state (`server.ts:635-655`). |
| `bb voice-input setup` | Set up the configured engine (`server.ts:657-670`). |
| `bb voice-input history 5` | Read recent successful transcriptions (`server.ts:737-756`). |

## Where to look next

- [Overview](docs/overview.md) — product shape and package parts.
- [Architecture](docs/architecture.md) — component boundaries and runtime paths.
- [Dictation](docs/features/dictation.md) — browser recording and draft insertion.
- [Optional contextual editing and safe dictation](docs/features/intent-postprocessing.md) — speaker-intent AI mode, manual Improve/Undo, stop on silence, and auto-send.
- [Transcription](docs/features/transcription.md) — providers and text pipeline.
- [Settings and engine management](docs/features/settings-and-engine-management.md) — configuration, keys, and model operations.
- [API and commands](docs/api.md) — plugin RPC, host RPC, AI service, and CLI.
- [Data model](docs/data-model.md) — persistent records and retention.
- [Deployment](docs/deployment.md) — install and operation procedure.
