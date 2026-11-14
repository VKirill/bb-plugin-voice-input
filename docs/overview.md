---
title: BB Voice Input — Overview
type: overview
created: 2026-10-01
updated: 2026-11-14
status: active
confidence: medium
tags: [voice-input, overview, bb-plugin]
sources:
  - package.json
  - server.ts
  - host.ts
  - app.tsx
  - src/contract.ts
  - src/frontend/global-voice-session.ts
  - src/frontend/words.ts
  - src/i18n/index.ts
  - src/settings-store.ts
  - src/paths.ts
  - python/voiced.py
  - python/download.py
  - scripts/embed-assets.mjs
---
# BB Voice Input — Overview

TL;DR: BB Voice Input is a BB plugin that records speech in the browser and sends it to a selected BB host for local or cloud transcription, optional text processing, and insertion into the composer (`server.ts:559-583`, `src/frontend/global-voice-session.ts:395-526`).

## What it is

The package registers a BB AI service named `local-voice`, a plugin settings page with composer Improve/Undo actions, and the `voice-input` CLI command group (`package.json:1-21`, `server.ts:559-616`, `app.tsx:1096-1116`). The browser owns microphone capture, optional stop-on-silence, draft-bound delivery, and manual post-edit actions; transcription runs on the selected host through the host contract (`src/frontend/global-voice-session.ts:250-393`, `src/contract.ts:97-219`). The interface has eight dictionaries, follows BB's document language in `auto` mode, and resolves regional language codes to their base language (`src/i18n/index.ts:13-36`, `src/frontend/words.ts:7-11`).

Transcription engines are local Whisper and GigaAM, or cloud Groq, OpenAI, and Google. Local engines use isolated Python virtual environments on the recognition host. Cloud engines send audio to the selected provider (`src/paths.ts:25-38`, `host.ts:292-366`). Vocabulary prompting, deterministic cleanup, and an optional AI pass (vocabulary-only or speaker-intent editing, automatic or on-demand) run in the host pipeline (`host.ts:196-242`, `host.ts:287-290`).

## Stack

- TypeScript with Node.js APIs; the package is an ES module (`package.json:1-4`).
- BB `>=0.48.1` and BB Plugin SDK `0.6.104` (`package.json:5-8`, `package.json:28-29`).
- Zod `^4.6.7` for RPC and settings validation (`package.json:22-27`).
- React UI, `@hugeicons/react` `^1.1.10`, and Radix components; TypeScript `^5.7.0` is a development dependency (`package.json:22-47`).
- Python transcription workers: `mlx-whisper` or GigaAM with Torch for local engines (`src/paths.ts:25-38`).

## Main parts

| Part | Responsibility |
|---|---|
| `server.ts` | Registers the settings RPC, CLI commands, AI service, and pushes settings to connected recognition hosts (`server.ts:367-583`, `server.ts:585-763`). |
| `host.ts` | Handles provider keys, settings files, engine setup/status, transcription, `improveText`, history, and model operations (`host.ts:449-648`). |
| `app.tsx` and `src/frontend/` | Render settings and composer Improve/Undo controls, and manage microphone triggers, global recording state, and composer insertion (`app.tsx:456-575`, `app.tsx:1096-1116`, `src/frontend/global-voice-session.ts:111-172`). |
| `src/` | Defines shared contracts, provider calls, settings normalization, cleanup, vocabulary repair, AI post-processing, secrets, and model storage (`src/contract.ts:10-237`, `src/settings-store.ts:13-166`). |
| `python/` | Runs local models in a socket-based daemon and downloads model assets (`python/voiced.py:1-9`, `python/download.py:1-9`). |
| `scripts/embed-assets.mjs` | Embeds Python files into a generated TypeScript asset module before plugin build (`scripts/embed-assets.mjs:1-31`). |

## Quick start

The package scripts and CLI expose the build, checks, installation, and local-engine setup commands (`package.json:61-69`, `server.ts:585-616`). Full host prerequisites and deployment steps live in [Deployment](deployment.md).

```sh
npm ci
npm run build
bb plugin install .
bb settings ai-services set voice local-voice
bb voice-input setup
```

## Where to look next

- System boundaries and call paths: [Architecture](architecture.md).
- User-visible behavior: [Dictation](features/dictation.md), [Transcription](features/transcription.md), [Intent post-processing and safe dictation](features/intent-postprocessing.md), and [Settings and engine management](features/settings-and-engine-management.md).
- BB RPC, host RPC, and CLI contract: [API](api.md).
- Persisted files and browser drafts: [Data model](data-model.md).
- Installation and configuration: [Deployment](deployment.md).
- Sharp edges: [Gotchas](gotchas.md).
- Code facts for agents: [PROJECT.md](../PROJECT.md).

<!-- lane-pilot:backlinks -->
## Referenced by

- [Deployment](deployment.md)
