# AGENTS.md

> Project map for AI agents. Update it when the structure changes significantly; the Documentation table is maintained by `/aif-docs`. The `bb-project-folders` and `gitnexus` blocks at the end of the file are rewritten by BB and GitNexus — do not edit them by hand.

## Project Overview

A BB voice input plugin: the browser records speech, local Whisper/GigaAM or cloud Groq/OpenAI/Google turn it into text, and the plugin cleans it up and inserts it into the BB chat draft. More in `.ai-factory/DESCRIPTION.md`.

## Tech Stack

- **Programming language:** TypeScript (strict, ES modules); Python 3 for local engines
- **Framework:** BB Plugin SDK `0.6.104` (BB `>=0.48.1`), React 19 for the interface
- **Database:** none — the BB plugin KV store and JSON/JSONL files on the recognition machine
- **ORM:** none; data validation with Zod 4

## Project Structure

```
bb-plugin-voice-input/
├── server.ts             # BB server: settings RPC, local-voice AI service, voice-input CLI
├── host.ts               # recognition machine: engines, keys, transcription, history
├── app.tsx               # browser: settings page, composer actions
├── src/                  # shared code: contracts, text processing, cloud, machine infrastructure
│   ├── frontend/         # browser recording, hotkeys, composer insertion
│   └── i18n/             # interface dictionaries (8 languages)
├── components/ui/        # shadcn interface components
├── lib/, hooks/          # interface utilities and hooks
├── python/               # recognition daemon and engines (embedded at build time)
├── scripts/              # embed-assets.mjs — embeds python/ into TypeScript
├── skills/voice-input/   # the plugin skill for BB agents
├── tests/                # node:test — unit and integration tests
├── docs/                 # project documentation
├── screenshots/          # screenshots for the README
├── .ai-factory/          # AI Factory context: description, architecture, rules, config
└── dist/                 # BB build (not in git)
```

## Key Entry Points

| File | Purpose |
|------|---------|
| `package.json` | plugin manifest (`bb.server`, `bb.host`, `bb.app`, `bb.skills`) and npm scripts |
| `server.ts` | BB server entry point |
| `host.ts` | recognition machine entry point |
| `app.tsx` | browser plugin app entry point |
| `src/contract.ts` | Zod config schema and the machine RPC contract |
| `src/settings-store.ts` | plugin settings and their defaults |
| `src/pipeline.ts` | shared cloud recognition and text processing pipeline |
| `python/voiced.py` | local recognition daemon on a Unix socket |

## Documentation

| Document | Path | Description |
|----------|------|-------------|
| README | `README.md` | project landing page |
| Getting Started | `docs/getting-started.md` | requirements, installation, verification, rollback |
| Dictation | `docs/usage.md` | hotkeys, insertion, vocabulary, AI pass |
| Configuration | `docs/configuration.md` | engines, machine, keys, data storage |
| CLI Commands | `docs/cli.md` | `bb voice-input` reference |
| Troubleshooting | `docs/troubleshooting.md` | common problems and sharp edges |
| Architecture | `docs/architecture.md` | runtimes, recording path, daemon |
| API Reference | `docs/api.md` | plugin and machine RPC, AI service |
| Development | `docs/development.md` | build, tests, change rules |
| Store description | `PLUGIN_OVERVIEW.md` | plugin card text for the BB store |

## AI Context Files

| File | Purpose |
|------|---------|
| `AGENTS.md` | this project map, section rules and GitNexus |
| `.ai-factory/DESCRIPTION.md` | project description, stack, non-functional requirements |
| `.ai-factory/ARCHITECTURE.md` | layers, dependency rules, anti-patterns |
| `.ai-factory/rules/base.md` | code conventions detected in the project |
| `.ai-factory/config.yaml` | AI Factory settings: languages, paths, git |
| `CLAUDE.md` | includes `AGENTS.md` for Claude Code and holds the GitNexus block |
| `skills/voice-input/SKILL.md` | the plugin skill BB gives to its agents |

## Agent Rules

- Do not chain shell commands with `&&` when each needs to be checked separately; run them one at a time.
  - Wrong: `git checkout main && git pull`
  - Right: first `git checkout main`, then `git pull origin main`
- Before editing, determine the runtime of the code (BB server, recognition machine or browser) and follow `.ai-factory/ARCHITECTURE.md`.
- After editing `python/`, run `npm run embed`; never edit `src/embedded-assets.generated.ts` by hand.
- Add new user-facing text to all 8 dictionaries in `src/i18n/`.
- API key values never go into RPC responses, the pushed config, logs, repository files or documentation.
- Minimum check for a change: `npm test` and `npm run typecheck`.

<!-- bb-project-folders:agents:start -->
# Section rules

User instructions take priority. Read the project AGENTS.md and parent sections first — their rules apply alongside these.

## Think before coding
- Don't assume silently: state assumptions; when unclear, ask.
- If a task has multiple interpretations, present the options and tradeoffs — don't pick silently.
- Prefer the simple path; if the request leads to overengineering, push back with a simpler proposal.

## Minimum and surgical changes
- Minimum code that solves the task: nothing speculative, no single-use abstractions, no error handling for impossible cases.
- Touch only what the task requires: don't "improve" adjacent code, comments or formatting; match the existing style.
- Remove only what your change made unused; mention other suspicious code instead of deleting it.
- Every changed line must trace back to the user request.

## Success criteria and verification
- Before writing, decide how you will verify the result: a test, a command, a scenario.
- "Fix the bug" means a reproducing check first, then the fix and a green result.
- Drive multi-step work as a "step → verify" list; a task is done when the original problem is verified, not when it "should work".
- If the change affects a running service, deploy and restart it so the result goes live, then check the fix on the running instance.

## Files and autonomy
- Keep the section root for real work (code, documents); everything temporary lives in its folder — artifacts/, notes/, tmp/ or a named subfolder.
- Chat files go to .bb/chats/<chat id>/: reports in artifacts/, notes and handoff in notes/, throwaway work in tmp/.
- Never edit thread.json or history/ — BB owns them.
- Inside the task scope decide yourself: don't ask what you can look up in the repository or docs.
<!-- bb-project-folders:agents:end -->

<!-- gitnexus:start -->
# GitNexus — Code Intelligence

This project is indexed by GitNexus as **bb-plugin-voice-input** (1747 symbols, 3620 relationships, 152 execution flows).

> Index stale? Run `node .gitnexus/run.cjs analyze --index-only` from the project root — it auto-selects an available runner. No `.gitnexus/run.cjs` yet? Bootstrap with `npx`, `bunx`, or `pnpm dlx` — e.g. `bunx gitnexus@latest analyze` (npm 11 npx crash; #1939).

## Always Do

- **MUST run impact before editing.** Use `impact({target: "symbolName", direction: "upstream"})` or `node .gitnexus/run.cjs impact "symbolName" --direction upstream --repo .`; report callers, processes, and risk. Never substitute grep for graph analysis.
- **MUST analyze graph changes before committing.** Use `detect_changes({scope: "all"})` (MCP) or `node .gitnexus/run.cjs detect-changes --scope all --repo .` (CLI fallback). `partial: true` or `truncated: true` is not a clean check — a zero means unseen, not unaffected; re-run it. For regression review: `detect_changes({scope: "compare", base_ref: "main"})` or `node .gitnexus/run.cjs detect-changes --scope compare --base-ref "main" --repo .`.
- MUST warn on HIGH/CRITICAL `risk` pre-edit; never use `riskSharedAxes` to waive a HIGH/CRITICAL `risk` warning. Compare File/symbol: MCP File omits axes; Graph-RAG expands File.
- **MUST treat `risk: UNKNOWN` as unresolved, not as low.** An empty caller set is not evidence the symbol is unused — it can also mean the callers are not resolvable by the index (plain-object property access, dynamic dispatch, cross-language calls). `impact` pairs `UNKNOWN` with a `riskNote` saying so. Confirm with a text search before treating the symbol as safe to change or delete; do not proceed on the strength of a zero.
- **MUST use `query({search_query: "concept"})` for concepts/flows, `context({name: "symbolName"})` for a named symbol, or `impact` for blast radius, on read-only callers, dependencies, imports, or execution flow.** Graph first; text search only for empty/`UNKNOWN`/literals.
- For security review, `explain({target: "fileOrSymbol"})` lists taint findings (source→sink flows; needs `analyze --pdg`).

## Never Do

- NEVER edit a function, class, or method before MCP/CLI impact analysis.
- NEVER ignore HIGH or CRITICAL risk warnings from impact analysis, and never read `UNKNOWN` as an all-clear — it means the walk could not answer, which is the one verdict that requires confirming by other means.
- NEVER rename symbols with find-and-replace — use `rename` which understands the call graph.
- NEVER commit before MCP/CLI graph change analysis.

## Resources

| Resource | Use for |
| --- | --- |
| `gitnexus://repo/bb-plugin-voice-input/context` | Codebase overview, check index freshness |
| `gitnexus://repo/bb-plugin-voice-input/clusters` | All functional areas |
| `gitnexus://repo/bb-plugin-voice-input/processes` | All execution flows |
| `gitnexus://repo/bb-plugin-voice-input/process/{name}` | Step-by-step execution trace |

## CLI

| Task | Read this skill file |
| --- | --- |
| Understand architecture / "How does X work?" | `.claude/skills/gitnexus-exploring/SKILL.md` |
| Blast radius / "What breaks if I change X?" | `.claude/skills/gitnexus-impact-analysis/SKILL.md` |
| Trace bugs / "Why is X failing?" | `.claude/skills/gitnexus-debugging/SKILL.md` |
| Rename / extract / split / refactor | `.claude/skills/gitnexus-refactoring/SKILL.md` |
| Tools, resources, schema reference | `.claude/skills/gitnexus-guide/SKILL.md` |
| Index, status, clean, wiki CLI commands | `.claude/skills/gitnexus-cli/SKILL.md` |

<!-- gitnexus:end -->
