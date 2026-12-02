# BB Voice Input — Base Project Rules

> [!NOTE]
> Conventions auto-detected from the codebase (version 0.2.24). Edit as needed.

## Naming Conventions

- **TypeScript files:** `kebab-case` (`src/key-resolution.ts`, `src/frontend/global-voice-session.ts`); React modules with JSX use `.tsx`.
- **Generated files:** `.generated.ts` suffix (`src/embedded-assets.generated.ts`); never edit them by hand, regenerate with `npm run embed`.
- **Variables and functions:** `camelCase` (`resolveProviderKey`, `transcribeCloud`, `mountRecorderLifecycle`).
- **Module constants:** `UPPER_SNAKE_CASE`, with the unit in the name when there is one (`PROMPT_BUDGET_CHARS`, `AI_PASS_TIMEOUT_MS`, `ENGINE_IDS`).
- **Types, interfaces, React components:** `PascalCase` (`VoiceConfig`, `KeySource`, `VoiceInputSettings`).
- **Zod schemas and contracts:** `camelCase` with a `Schema` / `Contract` suffix (`voiceConfigSchema`, `managementContract`).
- **Python:** `snake_case` for functions and modules, `PascalCase` for classes, private helpers prefixed with `_` (`_to_wav`, `_lock`).
- **Tests:** `tests/<module>.test.ts` for unit tests, `tests/<area>.integration.mjs|tsx` for integration tests; a test name is a short phrase about the behavior under test, in Russian or English (the project uses both).

## Module Structure

- `server.ts`, `host.ts`, `app.tsx` in the root are the three entry points (BB server, recognition machine, browser). They assemble modules from `src/` but do not share code with each other directly.
- `src/contract.ts` and `src/host-contract.ts` are the single source of RPC contracts and the config schema. A new method or field is described here with Zod first.
- `src/settings-store.ts` owns settings validation and defaults; patches are checked against known keys.
- `src/pipeline.ts` holds the cloud recognition and post-processing code shared by the server and the machine. Logic both need goes here instead of being duplicated.
- `src/frontend/` is browser-only code (recording, hotkeys, composer delivery). No Node APIs here.
- `src/i18n/` holds the interface dictionaries. New user-facing text is added to **all 8 dictionaries**; `tests/dictionary-completeness.test.ts` checks completeness.
- `components/ui/`, `lib/`, `hooks/` contain shadcn components and UI utilities under the `@/*` alias.
- `python/` holds the local engines. After editing a Python file run `npm run embed` (part of `npm run build`), otherwise the machine gets the old version. Line endings are LF only.
- Import style follows the neighbouring file: in `src/`, relative imports with the `.ts` extension; in `server.ts` / `host.ts`, with `.js`; in `app.tsx`, without an extension.

## Error Handling

- Expected failures inside modules use `throw new Error(...)` with a user-readable message; shared modules take the text from `dictionary(language)`.
- Recognition and text improvement on the machine (`transcribeDirect`, `improveText`) return a discriminated union `{ ok: true, ... } | { ok: false, error }` instead of throwing.
- An unknown error is turned into a string with `error instanceof Error ? error.message : String(error)` (the `describe` helper in `server.ts`).
- An empty `catch {}` is allowed only for best-effort actions (writing history, probing a socket, parsing optional JSON). The main recognition path is never silenced this way.
- Stale plugin context errors (`PluginContextStaleError`) end the work silently and do not crash the server (`isStaleContext`).
- Cloud provider errors name the real provider (Groq, OpenAI or Google) and the HTTP status.
- Network calls are bounded by a timeout via `AbortController`; the value is chosen per operation.

## Control Flow

- Prefer flat, readable control flow over deeply nested conditionals. Use guard clauses, early `return`/`continue`, small named helper methods, or explicit classification logic when they make the code easier to follow. Handle edge cases and irrelevant branches early so the main path stays visible.

## Logging

- Server logging goes only through `bb.log` from the Plugin SDK (`bb.log.warn` for best-effort failures, `bb.log.info` for service events), in English, with the cause via `describe(error)`.
- The code uses no `console.*` and no third-party logging libraries; do not add them.
- Failures reach the user through the RPC result and UI toasts; diagnostics go through `bb voice-input status`.
- Successful transcripts on the machine are appended to the JSONL history (`bb voice-input history`); cloud runs on the server keep no history.

## Security and Secrets

- Key values are never returned in settings RPC and never enter the pushed config: only "key is set" flags leave the machine.
- Secret files on the machine are written with mode `0600`.
- Settings store only the name of an Env Catalog entry. The server reads the value through the `env_get_value` RPC during cloud recognition and delivers it to the machine via `setSecret`; values never go into the repository or the documentation.

## Comments and Documentation

- Comments and JSDoc are written in Russian and explain the reason for a decision rather than retelling the code.
- Human documentation lives in `README.md` (landing page) and `docs/` following the `/aif-docs` structure; user-facing behavior goes into `docs/usage.md` and `docs/configuration.md`.

## Verifying Changes

- Minimum before handing off: `npm test` and `npm run typecheck`.
- When changing the machine, server or UI, also run `npm run build`, then `npm run test:host`, `npm run test:server`, `npm run test:ui`.
