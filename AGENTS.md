# AGENTS.md

> Карта проекта для ИИ-агентов. Обновляйте её при заметных изменениях структуры; таблицу «Документация» ведёт `/aif-docs`. Блоки `bb-project-folders` и `gitnexus` в конце файла перезаписываются BB и GitNexus — не правьте их вручную.

## Обзор проекта

BB-плагин голосового ввода: браузер записывает речь, локальные Whisper/GigaAM или облачные Groq/OpenAI/Google превращают её в текст, плагин чистит его и вставляет в черновик чата BB. Подробнее — в `.ai-factory/DESCRIPTION.md`.

## Технологический стек

- **Язык программирования:** TypeScript (strict, ES-модули); Python 3 для локальных движков
- **Фреймворк:** BB Plugin SDK `0.6.104` (BB `>=0.48.1`), React 19 для интерфейса
- **База данных:** нет — KV-хранилище плагина BB и файлы JSON/JSONL на машине распознавания
- **ORM:** нет; валидация данных — Zod 4

## Структура проекта

```
bb-plugin-voice-input/
├── server.ts             # сервер BB: RPC настроек, ИИ-сервис local-voice, CLI voice-input
├── host.ts               # машина распознавания: движки, ключи, транскрипция, история
├── app.tsx               # браузер: страница настроек, действия композера
├── src/                  # общий код: контракты, обработка текста, облако, инфраструктура машины
│   ├── frontend/         # браузерная запись, горячие клавиши, вставка в композер
│   └── i18n/             # словари интерфейса (8 языков)
├── components/ui/        # shadcn-компоненты интерфейса
├── lib/, hooks/          # утилиты и хуки интерфейса
├── python/               # демон и движки распознавания (встраиваются при сборке)
├── scripts/              # embed-assets.mjs — встраивание python/ в TypeScript
├── skills/voice-input/   # навык плагина для агентов BB
├── tests/                # node:test — модульные и интеграционные тесты
├── docs/                 # документация проекта (на русском)
├── screenshots/          # снимки экрана для README
├── .ai-factory/          # контекст AI Factory: описание, архитектура, правила, конфиг
└── dist/                 # сборка BB (не в git)
```

## Ключевые точки входа

| Файл | Назначение |
|------|------------|
| `package.json` | манифест плагина (`bb.server`, `bb.host`, `bb.app`, `bb.skills`) и npm-скрипты |
| `server.ts` | точка входа сервера BB |
| `host.ts` | точка входа машины распознавания |
| `app.tsx` | точка входа браузерного приложения плагина |
| `src/contract.ts` | Zod-схема конфига и RPC-контракт машины |
| `src/settings-store.ts` | настройки плагина и значения по умолчанию |
| `src/pipeline.ts` | общий конвейер облачного распознавания и обработки текста |
| `python/voiced.py` | демон локального распознавания на Unix-сокете |

## Документация

| Документ | Путь | Описание |
|----------|------|----------|
| README | `README.md` | лендинг проекта (на английском) |
| Быстрый старт | `docs/getting-started.md` | требования, установка, проверка, откат |
| Диктовка | `docs/usage.md` | горячие клавиши, вставка, словарь, ИИ-проход |
| Настройки | `docs/configuration.md` | движки, машина, ключи, хранение данных |
| Команды CLI | `docs/cli.md` | справочник `bb voice-input` |
| Неполадки | `docs/troubleshooting.md` | частые проблемы и подводные камни |
| Устройство | `docs/architecture.md` | среды выполнения, путь записи, демон |
| Справочник API | `docs/api.md` | RPC плагина и машины, ИИ-сервис |
| Разработка | `docs/development.md` | сборка, тесты, правила изменений |
| Описание для магазина | `PLUGIN_OVERVIEW.md` | текст карточки плагина в магазине BB |

## Файлы контекста ИИ

| Файл | Назначение |
|------|------------|
| `AGENTS.md` | эта карта проекта, правила раздела и GitNexus |
| `.ai-factory/DESCRIPTION.md` | описание проекта, стек, нефункциональные требования |
| `.ai-factory/ARCHITECTURE.md` | слои, правила зависимостей, антипаттерны |
| `.ai-factory/rules/base.md` | соглашения по коду, найденные в проекте |
| `.ai-factory/config.yaml` | настройки AI Factory: языки, пути, git |
| `CLAUDE.md` | подключает `AGENTS.md` для Claude Code и содержит блок GitNexus |
| `skills/voice-input/SKILL.md` | навык плагина, который BB даёт своим агентам |

## Правила для агентов

- Не объединяйте команды оболочки через `&&`, если каждую нужно проверить отдельно; запускайте их по очереди.
  - Неправильно: `git checkout main && git pull`
  - Правильно: сначала `git checkout main`, затем `git pull origin main`
- Перед правкой определите среду выполнения кода (сервер BB, машина распознавания или браузер) и следуйте `.ai-factory/ARCHITECTURE.md`.
- После правки `python/` запускайте `npm run embed`; `src/embedded-assets.generated.ts` руками не правьте.
- Новый текст для пользователя добавляйте во все 8 словарей `src/i18n/`.
- Значения API-ключей не попадают в ответы RPC, рассылаемый конфиг, журнал, файлы репозитория и документацию.
- Минимальная проверка изменения: `npm test` и `npm run typecheck`.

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
