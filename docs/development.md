[← API Reference](api.md) · [Back to README](../README.md)

# Development and Testing

Building, checks and rules for making changes.

## Setup

```sh
npm ci
```

You need Node.js with the built-in `node --test` runner and support for TypeScript files in tests, plus the `bb` CLI to build the plugin.

## Scripts

| Command | What it does |
|---------|--------------|
| `npm run embed` | embeds `python/*.py` into `src/embedded-assets.generated.ts` |
| `npm run build` | `embed`, then `bb plugin build` — builds `dist/` |
| `npm run typecheck` | type check with `tsc --noEmit` |
| `npm test` | unit tests `tests/*.test.ts` |
| `npm run test:host` | machine integration tests `tests/host-*.integration.mjs` |
| `npm run test:server` | server integration test `tests/server-integration.mjs` |
| `npm run test:ui` | interface tests `tests/*-ui.integration.*` with `tsx`, `jsdom` and Testing Library |

`test:host` and `test:server` work against the build in `dist/`, so run `npm run build` before them.

## Full Check

The order from the project README:

```sh
npm test
npm run typecheck
npm run build
npm run test:host
npm run test:ui
npm run test:server
```

The minimum before handing off a change is `npm test` and `npm run typecheck`. When you change the machine, the server or the interface, run the whole sequence.

## Tests

- The framework is the built-in `node:test` with `node:assert/strict`.
- Unit tests live in `tests/<module>.test.ts`, integration tests in `tests/*.integration.mjs|tsx`.
- A test name is a short phrase about the behavior under test, in Russian or English.
- `tests/dictionary-completeness.test.ts` checks that every interface dictionary has the same keys as the English one and that all messages are filled in.

## Change Rules

| What you change | What to do |
|-----------------|------------|
| Files in `python/` | run `npm run embed` (part of `build`); line endings are LF only |
| `src/embedded-assets.generated.ts` | do not edit by hand — it is regenerated |
| User-facing text | add the string to all 8 dictionaries in `src/i18n/` |
| An RPC method or config field | start with a Zod schema in `src/contract.ts` or `rpcContract`, then the handler and the call |
| Logic needed by both the server and the machine | put it in `src/pipeline.ts` instead of copying it |
| Provider keys | never return their values in RPC, config or logs |

Detailed code conventions are in [.ai-factory/rules/base.md](../.ai-factory/rules/base.md), layer rules in [.ai-factory/ARCHITECTURE.md](../.ai-factory/ARCHITECTURE.md).

## See Also

- [Architecture](architecture.md) — the plugin parts and how they connect
- [API Reference](api.md) — the contracts the tests check
- [Getting Started](getting-started.md) — installing the built plugin into BB
