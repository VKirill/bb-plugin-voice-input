---
title: BB Voice Input — Project Description
updated: 2026-12-01
version: 0.2.24
sources:
  - package.json
  - README.md
  - server.ts
  - host.ts
  - src/pipeline.ts
---

# BB Voice Input

> [!NOTE]
> A short project summary for AI Factory agents. Human documentation lives in `README.md` and `docs/`.

## What It Is

The BB plugin `bb-plugin-voice-input` (version 0.2.24, MIT license) adds voice input to BB chat. The browser records speech, the selected recognition machine (BB host) turns it into text, and the plugin inserts the result into the composer draft.

- **Recognition engines:** local Whisper (`mlx-whisper`) and GigaAM v3; cloud Groq, OpenAI and Google Gemini (`src/contract.ts`, `ENGINE_IDS`).
- **Text processing:** a hint built from the term vocabulary, deterministic term repair and cleanup, an optional AI pass in `terms` or `intent` mode (automatic or via the Improve / Undo button).
- **BB integration:** the `local-voice` AI service, the plugin settings page, composer actions (`Mod+Shift+U`), and the `bb voice-input` CLI command group.
- **Interface languages:** 8 dictionaries (en, ru, pt, es, de, fr, zh, ja); the speech language is a separate setting.
- **Origin:** the vocabulary repair algorithm, AI correction prompts and cleanup heuristics are adapted from the Voica project.

## Tech Stack

| Layer | Technologies |
|---|---|
| Language | TypeScript (`strict`, ES2022, ES modules, imports with the `.ts` extension) |
| Platform | BB `>=0.48.1`, `@get-bb/plugin-sdk` `0.6.104` (exact version in devDependencies) |
| Validation and contracts | Zod `^4.6.7`, `defineRpcContract` from the Plugin SDK |
| UI | React 19, Radix (checkbox, dialog, slot), `@hugeicons/react`, shadcn components in `components/ui/` (new-york style), Tailwind utilities (`clsx`, `tailwind-merge`, `class-variance-authority`) |
| Local engines | Python 3: a Unix-socket daemon (`python/voiced.py`), engines in `python/engines.py`, model download in `python/download.py`; requires `ffmpeg` |
| Cloud | OpenAI-compatible transcription APIs (OpenAI, Groq), Google Gemini API |
| Tests | built-in `node:test` + `node:assert/strict`; UI tests with `tsx`, `jsdom`, `@testing-library/react` |
| Build | `scripts/embed-assets.mjs` embeds the Python files into `src/embedded-assets.generated.ts`, then `bb plugin build` builds `dist/` |

The plugin has no database. Settings live in the BB plugin KV store, and machine data lives in JSON and JSONL files (see `docs/configuration.md`, section "Where Data Is Stored").

## Entry Points

| File | Runs on | Purpose |
|---|---|---|
| `server.ts` | BB server (plugin server) | settings-page RPC, the `local-voice` AI service, the `voice-input` CLI, config delivery to machines, server-side cloud recognition when the key comes from Env Catalog |
| `host.ts` | recognition machine (BB host) | engine and key management, `transcribeDirect` / `transcribeFile`, `improveText`, history and recordings |
| `app.tsx` | browser (plugin app) | settings page, composer actions, mounting the recording lifecycle |
| `src/frontend/` | browser | hotkeys, recording session, delivering text to the composer, Improve / Undo |
| `src/pipeline.ts` | server and machine | shared cloud recognition and text post-processing code |
| `python/voiced.py` | recognition machine | daemon that keeps the model in memory between requests |

## Architecture Notes

- **Three runtimes.** The server, the recognition machine and the browser talk only through the RPC contracts in `src/contract.ts` and `src/host-contract.ts`.
- **Secrets separate from settings.** Key values never enter the config the server pushes to machines and are never returned by settings RPC. On the machine, keys live in `secrets.json` with mode `0600`.
- **Cloud without the machine.** When a cloud engine key is linked to Env Catalog, the BB server calls the provider and the AI pass itself (`transcribeOnServer`). Such runs write no history and no recordings.
- **One active local daemon.** Switching the engine or Whisper model stops stale daemons; model requests are serialized through `_lock`.
- **SDK compatibility.** AI service registration tries the declaration variants in `src/ai-service-compat.ts`.
- **Safe auto-send.** Text is sent automatically only if the draft, route and selection have not changed since recording started and AI editing is not in `manual` or `intent` mode.

More on components and data flow: `docs/architecture.md`.

## Architecture

Layer rules, dependency directions and anti-patterns are described in `.ai-factory/ARCHITECTURE.md`.

Pattern: Layered Architecture, adapted to the three runtimes of a BB plugin.

## Commands

| Command | Purpose |
|---|---|
| `npm ci` | install dependencies from the lock file |
| `npm run build` | embed the Python files and build the plugin |
| `npm run typecheck` | type-check without building |
| `npm test` | core unit tests `tests/*.test.ts` |
| `npm run test:host` / `test:server` / `test:ui` | integration tests for the machine, server and UI (`test:host` and `test:server` use the build in `dist/`) |
| `bb voice-input status` / `setup` / `history 5` | engine status, installation, recent transcripts |

## Non-Functional Requirements

- **Privacy:** local engines do not send audio anywhere; keys do not leave the machine or Env Catalog.
- **Responsiveness:** the daemon keeps the model in memory, and `ping` answers immediately even during recognition.
- **Timeouts:** browser request — 60 s, manual improvement — 40 s, AI pass — 30 s, transfer to the machine — up to 10 minutes.
- **Portability:** separate hotkeys for Windows (`hotkeyWin*`, right Ctrl) and macOS (right Option); embedded Python files are stored with LF line endings.
- **Localization:** all user-facing messages go through the `src/i18n/` dictionaries.

## Project Documentation

- `README.md` — landing page: what it is, quick start, links to the documentation.
- `docs/` — getting started, dictation, configuration, CLI, troubleshooting, architecture, API, development.
- `PLUGIN_OVERVIEW.md` — description for the BB plugin store.
- `skills/voice-input/SKILL.md` — the plugin skill for BB agents.
